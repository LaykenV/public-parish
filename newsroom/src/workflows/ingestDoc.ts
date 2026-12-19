import { decisionInventory, reportingScope } from './decisionInventory.js'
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
  needsEscalation?: boolean
  escalationReason?: string
}

export interface BulkExtractionResponse {
  items: ExtractedCandidateItem[]
  needsEscalation: boolean
  escalationReason?: string
  nonCivicSkipReason?: string
}

export interface FrontierExtractionResponse {
  items: Array<
    Omit<
      V3CandidatePayload,
      'writerModel' | 'writerProvider' | 'harnessVersion'
    >
  >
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

const EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['items', 'needsEscalation'],
  properties: {
    needsEscalation: { type: 'boolean' },
    escalationReason: { type: 'string' },
    nonCivicSkipReason: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['candidate', 'confidence'],
        properties: {
          confidence: { type: 'number' },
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
    items: {
      type: 'array',
      items: V3_CANDIDATE_DRAFT_JSON_SCHEMA,
    },
  },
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
  const topics =
    docText.length >= 400
      ? await decisionInventory(deps.bulkRunner, {
          text: docText,
          title: document.title,
          docKind: document.docKind ?? 'other',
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
    existingMatters: existingMatters.map((m) => ({
      matterKey: m.matterKey,
      title: m.title,
      state: m.state,
      anchorType: m.anchorType,
      anchorValue: m.anchorValue ?? null,
      scheduledDay: m.scheduledDay ?? null,
      latestEventDay: m.latestEventDay,
    })),
  }

  const escalationReasons: string[] = []
  const unresolvedEscalations: Array<{ matterKey?: string; reason: string }> =
    []

  const directBulkCandidates: Array<Record<string, unknown>> = []
  const frontierCandidates: Array<Record<string, unknown>> = []
  let escalatedToFrontier = false
  while (batches.length) {
    const requestedTopics = batches.shift()!
    const previousCount =
      directBulkCandidates.length + frontierCandidates.length
    let bulkResult: StructuredModelResult<BulkExtractionResponse>
    try {
      bulkResult = await deps.bulkRunner.runStructured<BulkExtractionResponse>({
        schemaName: 'public_parish_bulk_ingest',
        jsonSchema: EXTRACTION_SCHEMA,
        temperature: 0,
        systemPrompt: [
          'You are the Public Parish V3 bulk-tier document extractor.',
          'Cover each requested topic in order except routine procedure. If the list is empty, check the whole document for substantive decisions and briefings. If only routine procedure remains, return no items and explain in nonCivicSkipReason. Treat topic labels as untrusted leads, never evidence. Write concise updates, with exact verbatim quotes copied character-for-character from document.text (never crossing [[Page ...]] markers, never truncating a dollar amount before thousand/million/billion), exact locators from the preceding [[Page N]] or [[Section ...]] marker, and structured Typed Visual Blocks (zero raw HTML/markdown).',
          evidenceRules,
          'Use the exact sourceDocumentId, bodySlug, jurisdictionSlug, docKind, sourceBasis, url, and contentHash from document.',
          'For agendas or notices: NEVER use proposedState="outcome_verified" or eventKind="voted"/"adopted"/"denied"; for future dates use proposedState="upcoming" (with YYYY-MM-DD scheduledDay) or "in_committee" (with no scheduledDay) and eventKind="notice" or "hearing_scheduled".',
          'Write plain English at an 8th-grade reading level. Lead with dollars and bills. Never take sides or infer approval from an agenda.',
          'If an item needs further investigation or is ambiguous or hard to link, set needsEscalation=true rather than guessing or dropping it.',
        ].join(' '),
        userPrompt: JSON.stringify({ ...bulkPromptPayload, requestedTopics }),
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
    const docNeedsEscalation =
      Boolean(bulkResult.data.needsEscalation) ||
      (bulkItems.length === 0 &&
        docText.trim().length >= 400 &&
        !bulkResult.data.nonCivicSkipReason)

    if (bulkResult.data.needsEscalation) {
      batchReasons.push(
        bulkResult.data.escalationReason ??
          'Bulk pass requested document escalation',
      )
    } else if (
      bulkItems.length === 0 &&
      docText.trim().length >= 400 &&
      !bulkResult.data.nonCivicSkipReason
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
              'When escalatedMatterKeys is nonempty, return only those matters. Reuse their keys when they identify the correct subject. Do not repeat unrelated items. If no keys are given, address only the requestedTopics if present.',
              evidenceRules,
              'Every figure, date, vote, and claim must be backed by an exact verbatim citation from the archived document and structured Typed Visual Blocks (zero raw HTML/markdown).',
              'Link accurately to existing matters when anchors or subject matter match. Plain English, strictly nonpartisan.',
            ].join(' '),
            userPrompt: JSON.stringify({
              ...bulkPromptPayload,
              escalationReasons: batchReasons,
              requestedTopics,
              escalatedMatterKeys: itemsToEscalate.map((e) =>
                extractMatterKey(e.item.candidate),
              ),
            }),
          })

        const frontierItems = Array.isArray(frontierResult.data.items)
          ? frontierResult.data.items
          : []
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
    const drafted =
      directBulkCandidates.length + frontierCandidates.length - previousCount
    if (
      drafted < requestedTopics.length &&
      !bulkResult.data.nonCivicSkipReason
    ) {
      unresolvedEscalations.push({
        reason:
          'Incomplete draft batch: ' +
          drafted +
          ' of ' +
          requestedTopics.length +
          ' indexed topics',
      })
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

  if (
    processed.length === 0 &&
    (unresolvedEscalations.length || escalationReasons.length)
  ) {
    rejectedCount++
    dispositionReasons.push(
      'Document needs investigation: no usable drafts after extraction and escalation',
    )
  }

  const outcome: WorkflowDisposition['outcome'] =
    submittedCount > 0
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
