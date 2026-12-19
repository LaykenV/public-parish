import {
  decisionInventory,
  priorityScoreRubric,
  reportingScope,
} from './decisionInventory.js'
import type { NewsroomReviewerApi, NewsroomWriterApi } from '../convexClient.js'
import {
  V3_CANDIDATE_DRAFT_JSON_SCHEMA,
  validateCandidateShape,
} from '../models/candidateSchema.js'
import { obtainCleanRoomReview } from '../models/cleanRoomReviewer.js'
import type { CleanRoomReviewOutput } from '../models/cleanRoomReviewer.js'
import type { ModelRunner, StructuredModelResult } from '../models/provider.js'
import { SubscriptionExtractionError } from '../models/subscriptionCodex.js'
import type {
  ArchivedSourceDocument,
  ExistingMatter,
  SubmitCandidateResponse,
  V3CandidatePayload,
  WorkflowDisposition,
} from '../types.js'

export interface ExtractedCandidateItem {
  candidate: Omit<
    V3CandidatePayload,
    'writerModel' | 'writerProvider' | 'harnessVersion'
  >
  confidence: number
  topicId?: string
  needsEscalation?: boolean
  escalationReason?: string
}

export interface SkippedTopicEntry {
  topicId: string
  topic: string
  reason: string
}

export interface TopicAssignmentEntry {
  matterKey: string
  topicId: string
}

export interface BulkExtractionResponse {
  items: ExtractedCandidateItem[]
  needsEscalation: boolean
  escalationReason?: string
  nonCivicSkipReason?: string
  skippedTopics?: SkippedTopicEntry[]
}

export interface FrontierExtractionResponse {
  items: Array<
    Omit<
      V3CandidatePayload,
      'writerModel' | 'writerProvider' | 'harnessVersion'
    >
  >
  topicAssignments?: TopicAssignmentEntry[]
  nonCivicSkipReason?: string
  skippedTopics?: SkippedTopicEntry[]
}

export interface IngestDocInput {
  sourceDocumentId: string
  bodySlug?: string
  document?: ArchivedSourceDocument
  jobId: string
  leaseToken: string
}

export interface IngestDocDeps {
  writerClient: Pick<
    NewsroomWriterApi,
    'getDoc' | 'listMatters' | 'submitCandidate'
  > &
    Partial<Pick<NewsroomWriterApi, 'stageReview' | 'getReviewStatus'>>
  /**
   * Optional inline reviewer dependencies (unit tests only).
   * Production split-container mode leaves `reviewerClient` unset and stages
   * candidates via `writerClient.stageReview` / `writerClient.getReviewStatus`.
   */
  reviewerClient?: Pick<NewsroomReviewerApi, 'attest'>
  bulkRunner: ModelRunner
  frontierRunner?: ModelRunner
  reviewers?: ReadonlyArray<ModelRunner>
  harnessVersion: string
  escalationConfidenceThreshold?: number
  highImpactPriorityThreshold?: number
  reviewPollIntervalMs?: number
  reviewWaitTimeoutMs?: number
  sleepFn?: (ms: number) => Promise<void>
}

export interface ProcessedCandidateResult {
  matterKey: string
  writerTier: 'bulk' | 'frontier'
  review?: CleanRoomReviewOutput
  submission?: SubmitCandidateResponse
  pendingReview?: boolean
  validationErrors?: string[]
}

export interface IngestDocResult {
  sourceDocumentId: string
  indexedTopicCount: number
  escalatedToFrontier: boolean
  escalationReasons: string[]
  unresolvedEscalations: Array<{ matterKey?: string; reason: string }>
  processed: ProcessedCandidateResult[]
  disposition: WorkflowDisposition
}

const SKIPPED_TOPICS_SCHEMA: Record<string, unknown> = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['topicId', 'topic', 'reason'],
    properties: {
      topicId: { type: 'string', minLength: 1 },
      topic: { type: 'string', minLength: 1 },
      reason: { type: 'string', minLength: 1 },
    },
  },
}

const TOPIC_ASSIGNMENTS_SCHEMA: Record<string, unknown> = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['matterKey', 'topicId'],
    properties: {
      matterKey: { type: 'string', minLength: 1 },
      topicId: { type: 'string', minLength: 1 },
    },
  },
}

const EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['items', 'needsEscalation'],
  properties: {
    needsEscalation: { type: 'boolean' },
    escalationReason: { type: 'string' },
    nonCivicSkipReason: { type: 'string' },
    skippedTopics: SKIPPED_TOPICS_SCHEMA,
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['candidate', 'confidence'],
        properties: {
          confidence: { type: 'number' },
          topicId: { type: 'string', minLength: 1 },
          needsEscalation: { type: 'boolean' },
          escalationReason: { type: 'string' },
          candidate: V3_CANDIDATE_DRAFT_JSON_SCHEMA,
        },
      },
    },
  },
}

const FRONTIER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    topicAssignments: TOPIC_ASSIGNMENTS_SCHEMA,
    nonCivicSkipReason: { type: 'string' },
    skippedTopics: SKIPPED_TOPICS_SCHEMA,
    items: {
      type: 'array',
      items: V3_CANDIDATE_DRAFT_JSON_SCHEMA,
    },
  },
}

interface RequestedTopicEntry {
  topicId: string
  label: string
}

function normalizeTopicLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ')
}

function collectValidSkippedTopicIds(
  requestedEntries: ReadonlyArray<RequestedTopicEntry>,
  skippedTopics: ReadonlyArray<SkippedTopicEntry> | undefined,
): Set<string> {
  const skippedIds = new Set<string>()
  if (
    !requestedEntries.length ||
    !Array.isArray(skippedTopics) ||
    !skippedTopics.length
  ) {
    return skippedIds
  }
  const labelById = new Map(
    requestedEntries.map((entry) => [
      entry.topicId,
      normalizeTopicLabel(entry.label),
    ]),
  )
  for (const entry of skippedTopics) {
    if (
      !entry ||
      typeof entry.topicId !== 'string' ||
      typeof entry.topic !== 'string' ||
      typeof entry.reason !== 'string' ||
      !entry.reason.trim()
    ) {
      continue
    }
    const expectedLabel = labelById.get(entry.topicId.trim())
    if (
      expectedLabel !== undefined &&
      normalizeTopicLabel(entry.topic) === expectedLabel
    ) {
      skippedIds.add(entry.topicId.trim())
    }
  }
  return skippedIds
}

function shouldEscalateItem(
  item: ExtractedCandidateItem,
  confidenceThreshold: number,
  priorityThreshold: number,
): string | null {
  if (item.needsEscalation) {
    return item.escalationReason ?? 'Bulk model requested frontier escalation'
  }
  if (item.confidence < confidenceThreshold) {
    return `Low bulk confidence (${item.confidence.toFixed(2)} < ${confidenceThreshold})`
  }
  if (item.candidate.priorityScore >= priorityThreshold) {
    return `High-impact priorityScore (${item.candidate.priorityScore} >= ${priorityThreshold})`
  }
  if (item.candidate.alertRecommended) {
    return 'Resident alert recommended (consequential item)'
  }
  if (
    item.candidate.eventKind === 'audit_finding' ||
    item.candidate.eventKind === 'contract_awarded' ||
    item.candidate.eventKind === 'adopted'
  ) {
    return `Consequential event kind "${item.candidate.eventKind}"`
  }
  return null
}

function hydrateCandidate(
  draft: unknown,
  writerModel: string,
  writerProvider: string,
  harnessVersion: string,
): Record<string, unknown> {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    return {}
  }
  return {
    ...(draft as Record<string, unknown>),
    writerModel,
    writerProvider,
    harnessVersion,
  }
}

function extractMatterKey(raw: unknown): string {
  if (
    raw &&
    typeof raw === 'object' &&
    typeof (raw as Record<string, unknown>).matterKey === 'string' &&
    ((raw as Record<string, unknown>).matterKey as string).trim().length > 0
  ) {
    return (raw as Record<string, unknown>).matterKey as string
  }
  return 'unknown-matter'
}

/**
 * Ingests an archived source document:
 * 1. Bulk-tier initial pass over the archived document using strict nested JSON Schema.
 * 2. Escalates uncertain, high-impact, malformed, or stuck items to Frontier tier.
 * 3. Validates every candidate's runtime shape via `validateCandidateShape` before review.
 * 4. Obtains independent cross-provider clean-room attestation (split-mode staging/polling
 *    in production, or injected reviewer in unit tests).
 * 5. Submits attested candidates with required `jobId` + `leaseToken` and returns a
 *    typed `WorkflowDisposition` so rejected submissions are never silently completed.
 */
export async function ingestArchivedDocument(
  input: IngestDocInput,
  deps: IngestDocDeps,
): Promise<IngestDocResult> {
  const confidenceThreshold = deps.escalationConfidenceThreshold ?? 0.8
  const priorityThreshold = deps.highImpactPriorityThreshold ?? 75

  const document =
    input.document ??
    (
      await deps.writerClient.getDoc({
        sourceDocumentId: input.sourceDocumentId,
      })
    ).document

  if (!document) {
    throw new Error(
      `Archived source document "${input.sourceDocumentId}" not found`,
    )
  }

  const bodySlug = input.bodySlug ?? document.bodySlug ?? 'unknown-body'
  const { matters: existingMatters } = await deps.writerClient.listMatters({
    ...((input.bodySlug ?? document.bodySlug)
      ? { bodySlug: input.bodySlug ?? document.bodySlug }
      : {}),
    limit: 50,
  })
  const mattersByKey = new Map<string, ExistingMatter>(
    existingMatters.map((m) => [m.matterKey, m]),
  )

  const docText = document.reparsedText ?? document.extractedText
  if (
    docText.trim().length >= 400 &&
    !/^\[\[(?:Page|Section) [^\]\n]+\]\]\s*$/im.test(docText)
  ) {
    throw new Error(
      'Archive has no page or section locators. Reparse the document before drafting.',
    )
  }
  const existingMatterSummaries = existingMatters.map((m) => ({
    matterKey: m.matterKey,
    title: m.title,
    state: m.state,
    anchorType: m.anchorType,
    anchorValue: m.anchorValue ?? null,
    scheduledDay: m.scheduledDay ?? null,
    latestEventDay: m.latestEventDay,
    priorityScore: m.priorityScore,
  }))
  const topics =
    docText.length >= 400
      ? await decisionInventory(deps.bulkRunner, {
          text: docText,
          title: document.title,
          docKind: document.docKind ?? 'other',
          existingMatters: existingMatterSummaries,
        })
      : []
  // Limit draft size per response without dropping the tail of a packet.
  // A short record or empty inventory still gets a full extraction pass.
  const batches: string[][] = []
  for (let start = 0; start < topics.length; start += 4) {
    batches.push(topics.slice(start, start + 4))
  }
  if (!batches.length) batches.push([])
  const evidenceRules = [
    reportingScope,
    priorityScoreRubric,
    'For a scaled table, quote the unit heading and the complete labeled row on the same page. Include adjacent rows in the same quote to show the column precision when the unit appears separately. Keep the original units in the quotes. Spell out the scale in prose. If the unit or its connection to the figure is unclear, omit that amount.',
    'Cite verbatim text within a single archive marker. Copy each exact locator. Never invent pages, marks, facts or an approval.',
    'Use exact dollar figures everywhere, including priorityRationale. Do not round, truncate, or calculate new amounts. For a decrease by a positive figure, keep that positive magnitude and write decrease in the label. Omit ambiguous charts.',
    'Use a vote breakdown only when the quote explicitly states the numeric tally. Do not count names or infer zeroes. Omit visuals if unnecessary.',
    'For a past agenda use awaiting_record and past tense. Separate a recommendation or introduction from adoption. Label draft minutes and leave final verification open.',
    'Check the title on its own. Preserve conditions in the title, summary and visuals. If a vote was only possible, say so or name the proposal without promising a vote.',
    'Quote explicit support for every count, including numbers written as words. Name listed people, tracts or cases without counting them. Report a total only when the source states it.',
    'Use an eventDay supported by the record. Never substitute today or the fetch date for a missing event date. Flag missing evidence for investigation. A notice cannot establish a verified outcome.',
    'Keep prose neutral. Avoid "vote for" and "vote against" even in scheduling or procedural descriptions. Say when a possible vote was listed, what required approval, or what passed or failed. Keep source quotes verbatim.',
    'Use existing matter keys and slugs for genuinely linked updates. Keep distinct numbered decisions separate.',
  ].join(' ')
  const bulkPromptPayload = {
    document: {
      sourceDocumentId: document.sourceDocumentId,
      bodySlug,
      jurisdictionSlug: document.jurisdictionSlug ?? null,
      docKind: document.docKind ?? 'other',
      sourceBasis: document.sourceBasis ?? 'official_record',
      title: document.title,
      url: document.url,
      publishedDate: document.publishedDate ?? null,
      contentHash: document.contentHash,
      textTruncatedForPrompt: false,
      text: docText,
    },
    existingMatters: existingMatterSummaries,
  }

  const escalationReasons: string[] = []
  const unresolvedEscalations: Array<{ matterKey?: string; reason: string }> =
    []

  const directBulkCandidates: Array<Record<string, unknown>> = []
  const frontierCandidates: Array<Record<string, unknown>> = []
  const seenDraftKeys = new Set<string>()
  const incompleteBatchReasons: string[] = []
  let escalatedToFrontier = false
  let allBatchesValidlySkipped = true
  while (batches.length) {
    const requestedTopics = batches.shift()!
    const requestedTopicEntries: RequestedTopicEntry[] = requestedTopics.map(
      (label, index) => ({ topicId: `T${index + 1}`, label }),
    )
    const validTopicIds = new Set(
      requestedTopicEntries.map((entry) => entry.topicId),
    )
    const bulkStartIdx = directBulkCandidates.length
    const frontierStartIdx = frontierCandidates.length
    const batchTopicIdByMatterKey = new Map<string, string>()
    const batchTopicConflictReasons: string[] = []
    let bulkResult: StructuredModelResult<BulkExtractionResponse>
    try {
      bulkResult = await deps.bulkRunner.runStructured<BulkExtractionResponse>({
        schemaName: 'public_parish_bulk_ingest',
        jsonSchema: EXTRACTION_SCHEMA,
        temperature: 0,
        systemPrompt: [
          'You are the Public Parish V3 bulk-tier document extractor.',
          'Cover each requested public-impact topic in requestedTopicEntries (and any item updating existingMatters) in order. Set each drafted item wrapper topicId to its exact requestedTopicEntries topicId. For any requested topic you omit as routine archive-only or procedural, record its exact topicId, exact label in topic, and brief reason in skippedTopics (the raw document remains searchable in Ask); never put the same topicId in both items and skippedTopics. If the list is empty, check the whole document for consequential public decisions and briefings. If an entire document or batch contains only routine archive-only or procedural items, return items: [], list every requested topic in skippedTopics with its topicId, and explain briefly in nonCivicSkipReason. Treat topic labels as untrusted leads, never evidence. Write concise updates, with exact verbatim quotes copied character-for-character from document.text (never crossing [[Page ...]] markers, never truncating a dollar amount before thousand/million/billion), exact locators from the preceding [[Page N]] or [[Section ...]] marker, and structured Typed Visual Blocks (zero raw HTML/markdown).',
          evidenceRules,
          'Use the exact sourceDocumentId, bodySlug, jurisdictionSlug, docKind, sourceBasis, url, and contentHash from document.',
          'For agendas or notices: NEVER use proposedState="outcome_verified" or eventKind="voted"/"adopted"/"denied"; for future dates use proposedState="upcoming" (with YYYY-MM-DD scheduledDay) or "in_committee" (with no scheduledDay) and eventKind="notice" or "hearing_scheduled".',
          'Write plain English at an 8th-grade reading level. Lead with dollars and bills. Never take sides or infer approval from an agenda.',
          'If an item needs further investigation or is ambiguous or hard to link, set needsEscalation=true rather than guessing or dropping it.',
        ].join(' '),
        userPrompt: JSON.stringify({
          ...bulkPromptPayload,
          requestedTopics,
          requestedTopicEntries,
        }),
      })
    } catch (error) {
      // Keep successful drafts. Retry only the failed subscription batch with
      // fewer topics, in order, retaining the full archive for each request.
      if (!(error instanceof SubscriptionExtractionError) || requestedTopics.length < 2) {
        throw error
      }
      const mid = Math.ceil(requestedTopics.length / 2)
      batches.unshift(requestedTopics.slice(0, mid), requestedTopics.slice(mid))
      continue
    }

    const bulkItems = Array.isArray(bulkResult.data.items)
      ? bulkResult.data.items
      : []

    const batchReasons: string[] = []
    const bulkSkippedTopicIds = collectValidSkippedTopicIds(
      requestedTopicEntries,
      bulkResult.data.skippedTopics,
    )
    const hasBulkBatchSkip =
      requestedTopics.length > 0
        ? bulkSkippedTopicIds.size >= requestedTopics.length
        : Boolean(bulkResult.data.nonCivicSkipReason?.trim())
    const docNeedsEscalation =
      Boolean(bulkResult.data.needsEscalation) ||
      (bulkItems.length === 0 &&
        docText.trim().length >= 400 &&
        !hasBulkBatchSkip)

    if (bulkResult.data.needsEscalation) {
      batchReasons.push(
        bulkResult.data.escalationReason ??
          'Bulk pass requested document escalation',
      )
    } else if (
      bulkItems.length === 0 &&
      docText.trim().length >= 400 &&
      !hasBulkBatchSkip
    ) {
      batchReasons.push(
        'Bulk pass returned zero candidates on a substantial document without a non-civic skip reason',
      )
    }

    const itemsToEscalate: Array<{
      item: ExtractedCandidateItem
      reason: string
    }> = []

    for (const item of bulkItems) {
      const hydratedBulk = hydrateCandidate(
        item.candidate,
        bulkResult.model,
        bulkResult.provider,
        deps.harnessVersion,
      )
      const preCheck = validateCandidateShape(hydratedBulk)
      if (!preCheck.valid) {
        const reason = `Malformed bulk candidate JSON: ${preCheck.errors.join('; ')}`
        batchReasons.push(`${extractMatterKey(item.candidate)}: ${reason}`)
        itemsToEscalate.push({ item, reason })
        continue
      }

      if (
        typeof item.topicId === 'string' &&
        validTopicIds.has(item.topicId.trim())
      ) {
        const key = extractMatterKey(item.candidate)
        const tid = item.topicId.trim()
        if (key !== 'unknown-matter') {
          const existingTid = batchTopicIdByMatterKey.get(key)
          if (existingTid !== undefined && existingTid !== tid) {
            batchTopicConflictReasons.push(
              `Conflicting topicIds for matterKey "${key}": ${existingTid} vs ${tid}`,
            )
          } else {
            batchTopicIdByMatterKey.set(key, tid)
          }
        }
      }
      const reason = shouldEscalateItem(
        item,
        confidenceThreshold,
        priorityThreshold,
      )
      // With one subscription runner the first draft already uses the
      // frontier model. Revisit uncertainty, not the same high score twice.
      if (
        reason &&
        (deps.frontierRunner !== deps.bulkRunner ||
          item.needsEscalation ||
          item.confidence < confidenceThreshold)
      ) {
        batchReasons.push(`${item.candidate.matterKey}: ${reason}`)
        itemsToEscalate.push({ item, reason })
      } else {
        directBulkCandidates.push(hydratedBulk)
      }
    }

    let frontierSkippedTopics: ReadonlyArray<SkippedTopicEntry> = []
    let frontierSkipReason: string | undefined
    if (docNeedsEscalation || itemsToEscalate.length > 0) {
      if (!deps.frontierRunner) {
        for (const reason of batchReasons) {
          unresolvedEscalations.push({ reason })
        }
        for (const { item } of itemsToEscalate) {
          directBulkCandidates.push(
            hydrateCandidate(
              item.candidate,
              bulkResult.model,
              bulkResult.provider,
              deps.harnessVersion,
            ),
          )
        }
      } else {
        escalatedToFrontier = true
        const frontierResult =
          await deps.frontierRunner.runStructured<FrontierExtractionResponse>({
            schemaName: 'public_parish_frontier_ingest',
            jsonSchema: FRONTIER_SCHEMA,
            temperature: 0,
            systemPrompt: [
              'You are the Public Parish V3 frontier-tier civic reporter.',
              'Handle complex, high-impact, or uncertain items escalated from bulk intake.',
              'When escalatedMatterKeys is nonempty, return only those matters. Reuse their keys when they identify the correct subject. Do not repeat unrelated items. If no keys are given, address only the requestedTopicEntries if present. Map each drafted matterKey to its exact requestedTopicEntries topicId in topicAssignments, record any omitted routine archive-only topics with their exact topicId and label in skippedTopics (never using the same topicId in both), and set nonCivicSkipReason if the whole batch is archive-only.',
              evidenceRules,
              'Every figure, date, vote, and claim must be backed by an exact verbatim citation from the archived document and structured Typed Visual Blocks (zero raw HTML/markdown).',
              'Link accurately to existing matters when anchors or subject matter match. Plain English, strictly nonpartisan.',
            ].join(' '),
            userPrompt: JSON.stringify({
              ...bulkPromptPayload,
              escalationReasons: batchReasons,
              requestedTopics,
              requestedTopicEntries,
              escalatedMatterKeys: itemsToEscalate.map((e) =>
                extractMatterKey(e.item.candidate),
              ),
            }),
          })

        frontierSkippedTopics = Array.isArray(frontierResult.data.skippedTopics)
          ? frontierResult.data.skippedTopics
          : []
        frontierSkipReason = frontierResult.data.nonCivicSkipReason
        const frontierItems = Array.isArray(frontierResult.data.items)
          ? frontierResult.data.items
          : []
        const frontierDraftKeys = new Set(
          frontierItems
            .map((draft) => extractMatterKey(draft))
            .filter((key) => key !== 'unknown-matter'),
        )
        if (Array.isArray(frontierResult.data.topicAssignments)) {
          for (const assignment of frontierResult.data.topicAssignments) {
            if (
              typeof assignment.matterKey !== 'string' ||
              typeof assignment.topicId !== 'string'
            ) {
              continue
            }
            const key = assignment.matterKey.trim()
            const tid = assignment.topicId.trim()
            if (!key || !validTopicIds.has(tid)) continue
            if (!frontierDraftKeys.has(key)) {
              batchTopicConflictReasons.push(
                `Frontier topicAssignment for "${key}" (${tid}) has no matching frontier draft`,
              )
              continue
            }
            const existingTid = batchTopicIdByMatterKey.get(key)
            if (existingTid !== undefined && existingTid !== tid) {
              batchTopicConflictReasons.push(
                `Conflicting topicIds for matterKey "${key}": ${existingTid} vs ${tid}`,
              )
              continue
            }
            batchTopicIdByMatterKey.set(key, tid)
          }
        }
        for (const draft of frontierItems) {
          frontierCandidates.push(
            hydrateCandidate(
              draft,
              frontierResult.model,
              frontierResult.provider,
              deps.harnessVersion,
            ),
          )
        }
      }
    }

    escalationReasons.push(...batchReasons)
    const batchRawDrafts = [
      ...directBulkCandidates.slice(bulkStartIdx),
      ...frontierCandidates.slice(frontierStartIdx),
    ]
    const batchUniqueDrafts: Array<Record<string, unknown>> = []
    for (const rawDraft of batchRawDrafts) {
      const key = extractMatterKey(rawDraft)
      if (key === 'unknown-matter' || seenDraftKeys.has(key)) continue
      seenDraftKeys.add(key)
      batchUniqueDrafts.push(rawDraft)
    }
    const drafted = batchUniqueDrafts.length
    const combinedSkippedTopics = [
      ...(Array.isArray(bulkResult.data.skippedTopics)
        ? bulkResult.data.skippedTopics
        : []),
      ...frontierSkippedTopics,
    ]
    const skippedTopicIds = collectValidSkippedTopicIds(
      requestedTopicEntries,
      combinedSkippedTopics,
    )
    const draftedTopicIds = new Set<string>()
    for (const rawDraft of batchUniqueDrafts) {
      const assignedTopicId = batchTopicIdByMatterKey.get(
        extractMatterKey(rawDraft),
      )
      if (assignedTopicId !== undefined) {
        draftedTopicIds.add(assignedTopicId)
      }
    }
    const overlappingTopicIds = [...draftedTopicIds].filter((id) =>
      skippedTopicIds.has(id),
    )
    const wholeBatchSkipped =
      requestedTopics.length === 0 &&
      drafted === 0 &&
      Boolean(
        bulkResult.data.nonCivicSkipReason?.trim() ||
          frontierSkipReason?.trim(),
      )
    if (batchTopicConflictReasons.length > 0) {
      allBatchesValidlySkipped = false
      for (const reason of batchTopicConflictReasons) {
        unresolvedEscalations.push({ reason })
        incompleteBatchReasons.push(reason)
      }
    } else if (overlappingTopicIds.length > 0) {
      allBatchesValidlySkipped = false
      const reason = `Overlapping drafted and skipped topicIds: ${overlappingTopicIds.join(', ')}`
      unresolvedEscalations.push({ reason })
      incompleteBatchReasons.push(reason)
    } else if (requestedTopics.length > 0) {
      const coveredCount = draftedTopicIds.size + skippedTopicIds.size
      if (coveredCount < requestedTopics.length) {
        allBatchesValidlySkipped = false
        const reason =
          'Incomplete draft batch: ' +
          draftedTopicIds.size +
          ' drafted and ' +
          skippedTopicIds.size +
          ' skipped of ' +
          requestedTopics.length +
          ' indexed topics'
        unresolvedEscalations.push({ reason })
        incompleteBatchReasons.push(reason)
      } else if (drafted === 0 && skippedTopicIds.size < requestedTopics.length) {
        allBatchesValidlySkipped = false
      }
    } else if (drafted === 0 && !wholeBatchSkipped) {
      allBatchesValidlySkipped = false
    }
  }
  const allWorkItems: Array<{
    rawCandidate: Record<string, unknown>
    writerTier: 'bulk' | 'frontier'
  }> = [
    ...directBulkCandidates.map((rawCandidate) => ({
      rawCandidate,
      writerTier: 'bulk' as const,
    })),
    ...frontierCandidates.map((rawCandidate) => ({
      rawCandidate,
      writerTier: 'frontier' as const,
    })),
  ]

  const processed: ProcessedCandidateResult[] = []
  let submittedCount = 0
  let rejectedCount = 0
  let stagedPendingCount = 0
  const dispositionReasons: string[] = []

  const getReviewForCandidate = async (
    candidate: V3CandidatePayload,
    existingMatter?: ExistingMatter,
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
        archivedEvidenceDocs: [document],
        existingMatter,
        jobId: input.jobId,
        bodySlug,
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

  const seenKeys = new Set<string>()
  for (const workItem of allWorkItems) {
    const validated = validateCandidateShape(workItem.rawCandidate)
    if (!validated.valid) {
      const matterKey = extractMatterKey(workItem.rawCandidate)
      const reason = `Candidate failed pre-review schema validation: ${validated.errors.join('; ')}`
      rejectedCount += 1
      dispositionReasons.push(`${matterKey}: ${reason}`)
      unresolvedEscalations.push({ matterKey, reason })
      processed.push({
        matterKey,
        writerTier: workItem.writerTier,
        validationErrors: validated.errors,
      })
      continue
    }

    let activeCandidate = validated.candidate
    if (seenKeys.has(activeCandidate.matterKey)) {
      unresolvedEscalations.push({
        matterKey: activeCandidate.matterKey,
        reason: 'Repeated matter key in document',
      })
      continue
    }
    seenKeys.add(activeCandidate.matterKey)
    let activeTier = workItem.writerTier
    const existingMatter = mattersByKey.get(activeCandidate.matterKey)

    let reviewOutcome = await getReviewForCandidate(
      activeCandidate,
      existingMatter,
    )

    if (reviewOutcome.status === 'pending') {
      stagedPendingCount += 1
      dispositionReasons.push(
        `${activeCandidate.matterKey}: ${reviewOutcome.notes}`,
      )
      processed.push({
        matterKey: activeCandidate.matterKey,
        writerTier: activeTier,
        pendingReview: true,
      })
      continue
    }

    let review = reviewOutcome.review

    // If a bulk-tier candidate was rejected by clean-room review and a frontier runner
    // is available, escalate once to Frontier instead of silently burying it.
    if (
      review.verdict === 'rejected' &&
      activeTier === 'bulk' &&
      deps.frontierRunner
    ) {
      escalatedToFrontier = true
      escalationReasons.push(
        `${activeCandidate.matterKey}: clean-room rejected bulk draft (${review.notes})`,
      )

      const repairResult =
        await deps.frontierRunner.runStructured<FrontierExtractionResponse>({
          schemaName: 'public_parish_frontier_repair',
          jsonSchema: FRONTIER_SCHEMA,
          temperature: 0,
          systemPrompt: [
            'You are the Public Parish V3 frontier-tier civic reporter repairing a rejected candidate.',
            evidenceRules,
            'Fix every citation, figure, visual block, or status issue identified below strictly using the archived source document.',
          ].join(' '),
          userPrompt: JSON.stringify({
            ...bulkPromptPayload,
            rejectedMatterKey: activeCandidate.matterKey,
            rejectedDraft: activeCandidate,
            reviewIssues: review.issues,
          }),
        })

      const repairedDraft = Array.isArray(repairResult.data.items)
        ? repairResult.data.items.at(0)
        : undefined
      if (repairedDraft !== undefined) {
        const hydratedRepair = hydrateCandidate(
          repairedDraft,
          repairResult.model,
          repairResult.provider,
          deps.harnessVersion,
        )
        const validatedRepair = validateCandidateShape(hydratedRepair)
        if (!validatedRepair.valid) {
          const reason = `Frontier repair failed pre-review schema validation: ${validatedRepair.errors.join('; ')}`
          rejectedCount += 1
          dispositionReasons.push(`${activeCandidate.matterKey}: ${reason}`)
          unresolvedEscalations.push({
            matterKey: activeCandidate.matterKey,
            reason,
          })
          processed.push({
            matterKey: activeCandidate.matterKey,
            writerTier: 'frontier',
            review,
            validationErrors: validatedRepair.errors,
          })
          continue
        }

        activeCandidate = validatedRepair.candidate
        activeTier = 'frontier'
        reviewOutcome = await getReviewForCandidate(
          activeCandidate,
          existingMatter,
        )
        if (reviewOutcome.status === 'pending') {
          stagedPendingCount += 1
          dispositionReasons.push(
            `${activeCandidate.matterKey}: ${reviewOutcome.notes}`,
          )
          processed.push({
            matterKey: activeCandidate.matterKey,
            writerTier: activeTier,
            pendingReview: true,
          })
          continue
        }
        review = reviewOutcome.review
      }
    }

    if (review.verdict === 'approved') {
      const submission = await deps.writerClient.submitCandidate({
        candidate: review.sanitizedCandidate,
        jobId: input.jobId,
        leaseToken: input.leaseToken,
      })

      if (submission.outcome === 'accepted') {
        submittedCount += 1
      } else {
        rejectedCount += 1
        const gateReason =
          submission.reasons.length > 0
            ? submission.reasons.join('; ')
            : 'Gate rejected candidate submission'
        dispositionReasons.push(
          `${review.sanitizedCandidate.matterKey}: ${gateReason}`,
        )
        unresolvedEscalations.push({
          matterKey: review.sanitizedCandidate.matterKey,
          reason: `Gate rejected candidate: ${gateReason}`,
        })
      }

      processed.push({
        matterKey: review.sanitizedCandidate.matterKey,
        writerTier: activeTier,
        review,
        submission,
      })
    } else {
      rejectedCount += 1
      const rejectReason = `Clean-room review rejected candidate: ${review.notes}`
      dispositionReasons.push(
        `${review.sanitizedCandidate.matterKey}: ${rejectReason}`,
      )
      unresolvedEscalations.push({
        matterKey: review.sanitizedCandidate.matterKey,
        reason: rejectReason,
      })
      processed.push({
        matterKey: review.sanitizedCandidate.matterKey,
        writerTier: activeTier,
        review,
      })
    }
  }

  for (const reason of incompleteBatchReasons) {
    rejectedCount += 1
    dispositionReasons.push(reason)
  }

  if (
    processed.length === 0 &&
    (unresolvedEscalations.length > 0 ||
      (escalationReasons.length > 0 && !allBatchesValidlySkipped))
  ) {
    rejectedCount += 1
    dispositionReasons.push(
      'Document needs investigation: no usable drafts after extraction and escalation',
    )
  }

  const outcome: WorkflowDisposition['outcome'] =
    incompleteBatchReasons.length > 0
      ? 'rejected'
      : submittedCount > 0
        ? 'published'
        : rejectedCount > 0
          ? 'rejected'
          : stagedPendingCount > 0
            ? 'staged_pending_review'
            : 'no_actionable_items'

  const disposition: WorkflowDisposition = {
    outcome,
    ...(dispositionReasons.length > 0 ? { reasons: dispositionReasons } : {}),
    submittedCount,
    rejectedCount,
  }

  return {
    sourceDocumentId: document.sourceDocumentId,
    indexedTopicCount: topics.length,
    escalatedToFrontier,
    escalationReasons,
    unresolvedEscalations,
    processed,
    disposition,
  }
}
