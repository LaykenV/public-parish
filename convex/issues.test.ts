/// <reference types="vite/client" />

import workflowTest from '@convex-dev/workflow/test'
import { convexTest } from 'convex-test'
import type { TestConvexForDataModelAndIdentity } from 'convex-test'
import { afterEach, expect, test, vi } from 'vitest'

import { api, internal } from './_generated/api'
import type { DataModel, Id } from './_generated/dataModel'
import {
  overrideGatewayTokenMinterForTests,
  resetGatewayTokenMinterForTests,
} from './ai/chatCompletions'
import {
  expectedIssueReviewVerdictV1,
  schemaNameForIssueCandidateV1,
  schemaNameForIssueReviewV1,
} from './issues/contractV1'
import type { IssueCandidateV1 } from './issues/contractV1'
import { MODEL_STEP_RETRY } from './pipeline/state'
import schema from './schema'
import { sha256HexOfText } from './sources/hashing'

const modules = import.meta.glob('./**/*.ts')
const GATEWAY_URL = 'https://ai-gateway.convex.dev/v1/chat/completions'
const TERRA_MODEL = 'openai/gpt-6.1-terra'
const LUNA_MODEL = 'openai/gpt-6-luna'
const LINKER_SCHEMA = schemaNameForIssueCandidateV1()
const REVIEWER_SCHEMA = schemaNameForIssueReviewV1()
const SHARED_COUNTERPARTY = 'Terrebonne Parish Consolidated Government'

type TestConvex = TestConvexForDataModelAndIdentity<DataModel>

type SeededIssueInput = {
  recordIds: Id<'decisionRecords'>[]
  currentVersionIds: Id<'publicationVersions'>[]
  citationsByRecord: Array<{
    recordId: Id<'decisionRecords'>
    titleCitationId: Id<'citations'>
    lifecycleCitationId: Id<'citations'>
  }>
}

async function initTest(fastModel: string = LUNA_MODEL): Promise<TestConvex> {
  vi.stubEnv('AI_SPENDING_GUARD_ENABLED', 'true')
  vi.stubEnv('FIRECRAWL_API_KEY', 'fc-test-key')
  vi.stubEnv('MODEL_STRONG_ID', TERRA_MODEL)
  vi.stubEnv('MODEL_FAST_ID', fastModel)
  overrideGatewayTokenMinterForTests(async () => 'test-scoped-token')
  const t = convexTest(schema, modules)
  await t.run(ctx => ctx.db.insert('aiSpendingAllowances', { scope: 'sources', enabled: true, allowanceMicros: 10_000_000, chargedMicros: 0, expiresAt: Date.now() + 31 * 86_400_000, updatedAt: Date.now() }))
  workflowTest.register(t)
  return t
}

async function seedGoogleFollow(
  t: TestConvex,
  targetKind: 'issue' | 'topic',
  targetKey: string,
): Promise<Id<'follows'>> {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      googleAccountId: `issue-alert-${targetKind}-${targetKey}`,
      email: `${targetKind}-${targetKey}@example.com`,
      emailVerified: true,
      createdAt: 1,
      updatedAt: 1,
      lastSignedInAt: 1,
    })
    const followId = await ctx.db.insert('follows', {
      ownerKind: 'google',
      ownerKey: `google:${userId}`,
      userId,
      targetKind,
      targetKey,
      targetTitle: targetKey,
      targetDetail: 'Issue alert test',
      createdAt: 1,
      updatedAt: 1,
    })
    await ctx.db.insert('notificationPreferences', {
      followId,
      cadence: 'weekly',
      createdAt: 1,
      updatedAt: 1,
    })
    return followId
  })
}

async function seedIssueInput(t: TestConvex): Promise<SeededIssueInput> {
  return await t.run(async (ctx) => {
    const jurisdictionId = await ctx.db.insert('jurisdictions', {
      name: 'Lafayette Parish',
      slug: 'lafayette-parish-issues',
      type: 'parish',
      state: 'LA',
      publicStatus: 'validating',
    })
    const governmentBodyId = await ctx.db.insert('governmentBodies', {
      jurisdictionId,
      name: 'Lafayette City Council',
      slug: 'lafayette-city-council-issues',
      bodyType: 'city_council',
      officialUrl: 'https://www.lafayettela.gov',
      publicStatus: 'validating',
    })
    const registryId = await ctx.db.insert('sourceRegistries', {
      governmentBodyId,
      officialDomains: ['lafayettela.gov'],
      seedUrls: ['https://apps.lafayettela.gov/obcouncil/'],
      sourceKinds: ['agenda', 'minutes'],
      expectedCadence: { kind: 'meeting_cycle' },
      discoveryMode: 'dynamic',
      status: 'validating',
    })
    const records: SeededIssueInput['citationsByRecord'] = []
    const currentVersionIds: Id<'publicationVersions'>[] = []

    for (const [recordIndex, sourceRecordId] of [
      'CO-022-2026',
      'CO-023-2026',
    ].entries()) {
      const recordId = await ctx.db.insert('decisionRecords', {
        recordKey: `record-key-${sourceRecordId}`,
        registryId,
        governmentBodyId,
        sourceRecordId,
        createdAt: 1_788_000_000_000 + recordIndex,
        updatedAt: 1_788_000_000_000 + recordIndex,
      })
      let previousVersionId: Id<'publicationVersions'> | null = null
      let currentTitleCitationId: Id<'citations'> | null = null
      let currentLifecycleCitationId: Id<'citations'> | null = null

      for (const versionNumber of [1, 2]) {
        const sourceKind = versionNumber === 1 ? 'agenda' : 'minutes'
        const lifecycleState = versionNumber === 1 ? 'scheduled' : 'decided'
        const title = `Donate surplus 2016 Crew Cab pickup ${sourceRecordId} to ${SHARED_COUNTERPARTY} in Lafayette Parish`
        const summary =
          versionNumber === 1
            ? `The council will consider donating a surplus pickup to ${SHARED_COUNTERPARTY}.`
            : `The council adopted the donation of a surplus pickup to ${SHARED_COUNTERPARTY}.`
        const sourceText = `${sourceRecordId}\n${title}\n${lifecycleState}\n${summary}`
        const normalizedStorageId = await ctx.storage.store(
          new Blob([sourceText], { type: 'text/markdown' }),
        )
        const rawStorageId = await ctx.storage.store(
          new Blob([`%PDF-1.7 ${sourceText}`], { type: 'application/pdf' }),
        )
        const snapshotId = await ctx.db.insert('sourceSnapshots', {
          registryId,
          canonicalUrl: `https://apps.lafayettela.gov/obcouncil/${sourceKind}/${sourceRecordId}`,
          retrievedUrl: `https://apps.lafayettela.gov/obcouncil/${sourceKind}/${sourceRecordId}`,
          contentHash: await sha256HexOfText(`raw-${sourceText}`),
          contentHashBasis: 'raw_artifact_v2',
          normalizedContentHash: await sha256HexOfText(sourceText),
          contentType: 'application/pdf',
          retrievalTime: 1_788_000_000_000 + versionNumber,
          version: 1,
          normalizedStorageId,
          normalizedContentType: 'text/markdown',
          normalizedByteLength: sourceText.length,
          rawStorageId,
          rawContentType: 'application/pdf',
          rawByteLength: sourceText.length + 9,
          truncation: { truncated: false },
          firecrawlMetadata: {},
        })
        const extractionRunId = await ctx.db.insert('pipelineRuns', {
          registryId,
          trigger: 'manual_extraction',
          state: 'succeeded',
          processorVersion: 'v1.14',
          snapshotId,
          sourceKind,
          targetRecordId: sourceRecordId,
          startedAt: 1_788_000_000_100 + versionNumber,
          completedAt: 1_788_000_000_200 + versionNumber,
        })
        const extractionId = await ctx.db.insert('extractions', {
          runId: extractionRunId,
          registryId,
          snapshotId,
          sourceKind,
          targetRecordId: sourceRecordId,
          promptVersion: 'v1.5',
          schemaVersion: 'v1',
          processorVersion: 'v1.14',
          modelRole: 'MODEL_STRONG',
          modelId: TERRA_MODEL,
          route: 'ai_gateway',
          state: 'extracted',
          createdAt: 1_788_000_000_150 + versionNumber,
        })
        const candidateId = await ctx.db.insert('decisionCandidates', {
          extractionId,
          runId: extractionRunId,
          registryId,
          snapshotId,
          sourceKind,
          targetRecordId: sourceRecordId,
          sourceRecordId,
          recordType: versionNumber === 1 ? 'proposal' : 'vote',
          title,
          bodyName: 'Lafayette City Council',
          meetingAt: '2026-04-21T17:30:00-05:00',
          lifecycleState,
          plainLanguageSummary: summary,
          affectedPlaces: ['Lafayette Parish', 'Terrebonne Parish'],
          amounts: [],
          publicActions: [],
          state: 'deterministically_validated',
          promptVersion: 'v1.5',
          schemaVersion: 'v1',
          modelRole: 'MODEL_STRONG',
          modelId: TERRA_MODEL,
          route: 'ai_gateway',
          createdAt: 1_788_000_000_160 + versionNumber,
        })
        const publicationRunId = await ctx.db.insert('pipelineRuns', {
          registryId,
          trigger: 'manual_publication',
          state: 'succeeded',
          processorVersion: 'v1',
          snapshotId,
          sourceKind,
          targetRecordId: sourceRecordId,
          candidateId,
          upstreamRunId: extractionRunId,
          startedAt: 1_788_000_000_300 + versionNumber,
          completedAt: 1_788_000_000_400 + versionNumber,
        })
        const reviewStageId = await ctx.db.insert('pipelineStages', {
          runId: publicationRunId,
          stage: 'review',
          idempotencyKey: `review-${sourceRecordId}-${versionNumber}`,
          state: 'succeeded',
          attempt: 1,
        })
        const reviewId = await ctx.db.insert('reviews', {
          runId: publicationRunId,
          stageId: reviewStageId,
          candidateId,
          extractionId,
          registryId,
          snapshotId,
          inputHash: `review-input-${sourceRecordId}-${versionNumber}`,
          state: 'succeeded',
          verdict: 'pass',
          modelRole: 'MODEL_FAST',
          modelId: LUNA_MODEL,
          route: 'ai_gateway',
          promptVersion: 'v1.2',
          schemaVersion: 'v1',
          processorVersion: 'v1',
          createdAt: 1_788_000_000_350 + versionNumber,
        })
        const publicationVersionId = await ctx.db.insert(
          'publicationVersions',
          {
            recordId,
            runId: publicationRunId,
            candidateId,
            reviewId,
            snapshotId,
            version: versionNumber,
            mode: 'full',
            reasonCode: 'evidence_accepted',
            policyVersion: 'v1',
            payloadVersion: 'v1',
            payloadHash: await sha256HexOfText(
              `${sourceRecordId}-${versionNumber}`,
            ),
            payload: {
              kind: 'full',
              sourceRecordId,
              recordType: versionNumber === 1 ? 'proposal' : 'vote',
              title,
              bodyName: 'Lafayette City Council',
              meetingAt: '2026-04-21T17:30:00-05:00',
              lifecycleState,
              plainLanguageSummary: summary,
              affectedPlaces: ['Lafayette Parish', 'Terrebonne Parish'],
              amounts: [],
              publicActions: [],
              source: {
                snapshotId,
                sourceKind,
                officialUrl: `https://apps.lafayettela.gov/obcouncil/${sourceKind}/${sourceRecordId}`,
                retrievedAt: 1_788_000_000_000 + versionNumber,
              },
            },
            createdAt: 1_788_000_000_400 + versionNumber,
          },
        )
        const titleFactId = await ctx.db.insert('candidateFacts', {
          candidateId,
          extractionId,
          fieldPath: '/title',
          value: title,
          sourceSnapshotId: snapshotId,
          excerpt: title,
        })
        const bodyFactId = await ctx.db.insert('candidateFacts', {
          candidateId,
          extractionId,
          fieldPath: '/bodyName',
          value: 'Lafayette City Council',
          sourceSnapshotId: snapshotId,
          excerpt: 'Lafayette City Council',
        })
        const lifecycleFactId = await ctx.db.insert('candidateFacts', {
          candidateId,
          extractionId,
          fieldPath: '/lifecycleState',
          value: lifecycleState,
          sourceSnapshotId: snapshotId,
          excerpt: `${sourceRecordId} ${lifecycleState}`,
        })
        const titleCitationId = await ctx.db.insert('citations', {
          publicationVersionId,
          candidateFactId: titleFactId,
          fieldPath: '/title',
          snapshotId,
          officialUrl: `https://apps.lafayettela.gov/obcouncil/${sourceKind}/${sourceRecordId}`,
          excerpt: title,
          normalizedStartOffset: 0,
          normalizedEndOffset: title.length,
          retrievedAt: 1_788_000_000_000 + versionNumber,
        })
        await ctx.db.insert('citations', {
          publicationVersionId,
          candidateFactId: bodyFactId,
          fieldPath: '/bodyName',
          snapshotId,
          officialUrl: `https://apps.lafayettela.gov/obcouncil/${sourceKind}/${sourceRecordId}`,
          excerpt: 'Lafayette City Council',
          normalizedStartOffset: 0,
          normalizedEndOffset: 'Lafayette City Council'.length,
          retrievedAt: 1_788_000_000_000 + versionNumber,
        })
        const lifecycleCitationId = await ctx.db.insert('citations', {
          publicationVersionId,
          candidateFactId: lifecycleFactId,
          fieldPath: '/lifecycleState',
          snapshotId,
          officialUrl: `https://apps.lafayettela.gov/obcouncil/${sourceKind}/${sourceRecordId}`,
          excerpt: `${sourceRecordId} ${lifecycleState}`,
          normalizedStartOffset: title.length + 1,
          normalizedEndOffset: title.length + lifecycleState.length + 2,
          retrievedAt: 1_788_000_000_000 + versionNumber,
        })
        await ctx.db.patch(extractionId, { candidateId })
        if (versionNumber === 2 && previousVersionId) {
          await ctx.db.insert('materialChanges', {
            recordId,
            previousPublicationVersionId: previousVersionId,
            currentPublicationVersionId: publicationVersionId,
            classification: 'decided',
            material: true,
            fieldChanges: [
              {
                fieldPath: '/lifecycleState',
                kind: 'changed',
                previousValue: JSON.stringify('scheduled'),
                currentValue: JSON.stringify('decided'),
              },
            ],
            createdAt: 1_788_000_000_500 + recordIndex,
          })
          currentTitleCitationId = titleCitationId
          currentLifecycleCitationId = lifecycleCitationId
          currentVersionIds.push(publicationVersionId)
          await ctx.db.patch(recordId, {
            currentPublishedVersionId: publicationVersionId,
            currentMode: 'full',
            updatedAt: 1_788_000_000_500 + recordIndex,
          })
        }
        previousVersionId = publicationVersionId
      }
      if (!currentTitleCitationId || !currentLifecycleCitationId) {
        throw new Error('Current publication citations were not seeded')
      }
      records.push({
        recordId,
        titleCitationId: currentTitleCitationId,
        lifecycleCitationId: currentLifecycleCitationId,
      })
    }
    records.sort((left, right) => left.recordId.localeCompare(right.recordId))
    currentVersionIds.sort((left, right) => left.localeCompare(right))
    return {
      recordIds: records.map((record) => record.recordId),
      currentVersionIds,
      citationsByRecord: records,
    }
  })
}

async function advanceCurrentVersions(
  t: TestConvex,
  seeded: SeededIssueInput,
  material = false,
): Promise<SeededIssueInput> {
  return await t.run(async (ctx) => {
    const citationsByRecord: SeededIssueInput['citationsByRecord'] = []
    const currentVersionIds: Id<'publicationVersions'>[] = []
    for (const seededRecord of seeded.citationsByRecord) {
      const record = await ctx.db.get(seededRecord.recordId)
      const previous = record?.currentPublishedVersionId
        ? await ctx.db.get(record.currentPublishedVersionId)
        : null
      if (!record || !previous || previous.payload === null) {
        throw new Error('Current publication is missing')
      }
      const currentPublicationVersionId = await ctx.db.insert(
        'publicationVersions',
        {
          recordId: record._id,
          runId: previous.runId,
          candidateId: previous.candidateId,
          reviewId: previous.reviewId,
          snapshotId: previous.snapshotId,
          version: previous.version + 1,
          mode: previous.mode,
          reasonCode: previous.reasonCode,
          policyVersion: previous.policyVersion,
          payloadVersion: previous.payloadVersion,
          payloadHash: await sha256HexOfText(`${previous.payloadHash}-refresh`),
          payload: previous.payload,
          createdAt: previous.createdAt + 1_000,
        },
      )
      const previousCitations = await ctx.db
        .query('citations')
        .withIndex('by_publication_and_field_path', (q) =>
          q.eq('publicationVersionId', previous._id),
        )
        .collect()
      let titleCitationId: Id<'citations'> | null = null
      let lifecycleCitationId: Id<'citations'> | null = null
      for (const citation of previousCitations) {
        const citationId = await ctx.db.insert('citations', {
          publicationVersionId: currentPublicationVersionId,
          candidateFactId: citation.candidateFactId,
          fieldPath: citation.fieldPath,
          snapshotId: citation.snapshotId,
          officialUrl: citation.officialUrl,
          excerpt: citation.excerpt,
          page: citation.page,
          section: citation.section,
          normalizedStartOffset: citation.normalizedStartOffset,
          normalizedEndOffset: citation.normalizedEndOffset,
          retrievedAt: citation.retrievedAt,
        })
        if (citation.fieldPath === '/title') titleCitationId = citationId
        if (citation.fieldPath === '/lifecycleState') {
          lifecycleCitationId = citationId
        }
      }
      if (!titleCitationId || !lifecycleCitationId) {
        throw new Error('Copied publication citations are incomplete')
      }
      await ctx.db.insert('materialChanges', {
        recordId: record._id,
        previousPublicationVersionId: previous._id,
        currentPublicationVersionId,
        classification: material ? 'amended' : 'no_public_change',
        material,
        fieldChanges: material
          ? [
              {
                fieldPath: '/plainLanguageSummary',
                kind: 'changed',
                previousValue: JSON.stringify(previous.payload),
                currentValue: JSON.stringify(previous.payload),
              },
            ]
          : [],
        createdAt: previous.createdAt + 1_000,
      })
      await ctx.db.patch(record._id, {
        currentPublishedVersionId: currentPublicationVersionId,
        currentMode: previous.mode === 'withheld' ? undefined : previous.mode,
        updatedAt: previous.createdAt + 1_000,
      })
      currentVersionIds.push(currentPublicationVersionId)
      citationsByRecord.push({
        recordId: record._id,
        titleCitationId,
        lifecycleCitationId,
      })
    }
    citationsByRecord.sort((left, right) =>
      left.recordId.localeCompare(right.recordId),
    )
    currentVersionIds.sort((left, right) => left.localeCompare(right))
    return {
      recordIds: citationsByRecord.map((item) => item.recordId),
      currentVersionIds,
      citationsByRecord,
    }
  })
}

function issueCandidate(
  seeded: SeededIssueInput,
  options: {
    genericSignal?: boolean
    jurisdictionSignal?: boolean
    secondFactor?: boolean
    topic?: string
  } = {},
): IssueCandidateV1 {
  const topic = options.topic ?? 'public assets'
  const titleCitations = seeded.citationsByRecord.map(
    (record) => record.titleCitationId,
  )
  const lifecycleCitations = seeded.citationsByRecord.map(
    (record) => record.lifecycleCitationId,
  )
  const links = seeded.recordIds.map((recordId, index) => ({
    recordId,
    relationship: 'same_subject_and_counterparty' as const,
    reason: `Decision ${index + 1} donates a surplus pickup to ${SHARED_COUNTERPARTY}.`,
  }))
  const signalValue = options.genericSignal
    ? 'donation'
    : options.jurisdictionSignal
      ? 'Lafayette Parish'
      : SHARED_COUNTERPARTY
  const importanceFactors: IssueCandidateV1['importanceFactors'] = [
    {
      factor: 'public_money',
      level: 'absent',
      rationale: '',
    },
    {
      factor: 'public_assets',
      level: 'low',
      rationale: 'The decisions transfer two surplus public pickup trucks.',
    },
    {
      factor: 'land_use',
      level: 'absent',
      rationale: '',
    },
    {
      factor: 'health_safety',
      level: 'absent',
      rationale: '',
    },
    {
      factor: 'rights_access',
      level: 'absent',
      rationale: '',
    },
    {
      factor: 'service_delivery',
      level: options.secondFactor ? 'low' : 'absent',
      rationale: options.secondFactor
        ? 'The recipient government may use the transferred vehicles for services.'
        : '',
    },
    {
      factor: 'public_deadline',
      level: 'absent',
      rationale: '',
    },
  ]
  const facts: IssueCandidateV1['facts'] = [
    {
      fieldPath: '/title',
      value: 'Donation of two surplus pickup trucks to Terrebonne Parish',
      citationIds: titleCitations,
    },
    {
      fieldPath: '/summary',
      value:
        'The Lafayette City Council adopted two separate donations of surplus pickup trucks to Terrebonne Parish Consolidated Government.',
      citationIds: titleCitations,
    },
    {
      fieldPath: '/lifecycleState',
      value: 'decided',
      citationIds: lifecycleCitations,
    },
    {
      fieldPath: '/topics/0',
      value: topic,
      citationIds: titleCitations,
    },
    ...links.map((link, index) => ({
      fieldPath: `/links/${index}/reason`,
      value: link.reason,
      citationIds: titleCitations,
    })),
    {
      fieldPath: '/sharedSignals/0/value',
      value: signalValue,
      citationIds: titleCitations,
    },
    {
      fieldPath: '/importanceFactors/public_assets/rationale',
      value: 'The decisions transfer two surplus public pickup trucks.',
      citationIds: titleCitations,
    },
  ]
  if (options.secondFactor) {
    facts.push({
      fieldPath: '/importanceFactors/service_delivery/rationale',
      value:
        'The recipient government may use the transferred vehicles for services.',
      citationIds: titleCitations,
    })
  }
  return {
    title: 'Donation of two surplus pickup trucks to Terrebonne Parish',
    summary:
      'The Lafayette City Council adopted two separate donations of surplus pickup trucks to Terrebonne Parish Consolidated Government.',
    lifecycleState: 'decided',
    nextKnownAction: null,
    topics: [topic],
    links,
    sharedSignals: [
      {
        kind: options.jurisdictionSignal ? 'location' : 'counterparty',
        value: signalValue,
        citationIds: titleCitations,
      },
    ],
    importanceFactors,
    facts,
  }
}

function issueReview(
  candidate: IssueCandidateV1,
  overrides: Partial<
    Record<string, 'supported' | 'unclear' | 'unsupported'>
  > = {},
) {
  const checks = candidate.facts.map((fact) => ({
    fieldPath: fact.fieldPath,
    assessment: overrides[fact.fieldPath] ?? 'supported',
    detail:
      (overrides[fact.fieldPath] ?? 'supported') === 'supported'
        ? 'The cited excerpts directly support this value.'
        : 'The cited excerpts do not directly support this value.',
  }))
  const findings: Array<{
    code: string
    severity: 'info' | 'limited' | 'fail'
    fieldPath: string | null
    detail: string
  }> = []
  return {
    verdict: expectedIssueReviewVerdictV1({ checks, findings }),
    checks,
    findings,
  }
}

function gatewaySchemaName(request: Record<string, unknown>): string {
  const format = request.response_format as
    | { json_schema?: { name?: unknown } }
    | undefined
  const name = format?.json_schema?.name
  if (typeof name !== 'string') {
    throw new Error('Gateway request has no response_format.json_schema.name')
  }
  return name
}

// Answers each gateway request with the next reply stubbed for the schema the
// request names, repeating that schema's last reply once its list runs out.
// Picking by schema, not by call order, matters because the linker and
// reviewer steps run with workpool retries on. convex-test's storage write
// checks a global "in a transaction" flag, so an action's ctx.storage.store
// that runs while a timer-fired workpool mutation holds the lock skips its own
// transaction and throws once that mutation commits. The workpool then retries
// the step, and the retry must get its own schema's reply, not the next one.
function stubIssueFetch(
  responses: Array<{ schema: string; model: string; content: unknown }>,
  requests: Array<Record<string, unknown>> = [],
) {
  let total = 0
  const callsBySchema = new Map<string, number>()
  const fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url
      if (url !== GATEWAY_URL) throw new Error(`Unexpected URL ${url}`)
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>
      requests.push(request)
      const schemaName = gatewaySchemaName(request)
      const replies = responses.filter((reply) => reply.schema === schemaName)
      if (replies.length === 0) {
        throw new Error(`No stubbed gateway reply for schema ${schemaName}`)
      }
      const call = callsBySchema.get(schemaName) ?? 0
      callsBySchema.set(schemaName, call + 1)
      const response = replies[Math.min(call, replies.length - 1)]
      total += 1
      return new Response(
        JSON.stringify({
          id: `issue-response-${total}`,
          object: 'chat.completion',
          model: response.model,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: JSON.stringify(response.content),
                refusal: null,
              },
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 1_000,
            completion_tokens: 500,
            total_tokens: 1_500,
            prompt_tokens_details: { cached_tokens: 100 },
            completion_tokens_details: { reasoning_tokens: 200 },
          },
        }),
        { status: 200 },
      )
    },
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

async function startAndDrain(
  t: TestConvex,
  recordIds: Id<'decisionRecords'>[],
) {
  const started = await t.mutation(internal.operations.issues.startIssueBuild, {
    recordIds,
    trigger: 'manual_issue_build',
  })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()
  return started
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  resetGatewayTokenMinterForTests()
})

test('two atomic decisions publish one cited issue, score, timeline, and material change', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const topicFollowId = await seedGoogleFollow(t, 'topic', 'public-assets')
  const candidate = issueCandidate(seeded, {
    topic: 'Surplus 2016 Crew Cab pickups',
  })
  const requests: Array<Record<string, unknown>> = []
  const fetchMock = stubIssueFetch(
    [
      { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
      { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) },
    ],
    requests,
  )

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.run?.state).toBe('succeeded')
  // Each model step runs with workpool retries on. Under convex-test an
  // action's storage write can land outside its transaction and throw (see
  // stubIssueFetch), so a step can run twice. A retry resends the same request
  // and records its own aiCalls row, so check per step instead of a fixed total.
  const linkerRequests = requests.filter(
    (request) => gatewaySchemaName(request) === LINKER_SCHEMA,
  )
  const reviewerRequests = requests.filter(
    (request) => gatewaySchemaName(request) === REVIEWER_SCHEMA,
  )
  expect(linkerRequests.length).toBeGreaterThanOrEqual(1)
  expect(reviewerRequests.length).toBeGreaterThanOrEqual(1)
  // No step may call the gateway more often than its retry policy allows.
  expect(linkerRequests.length).toBeLessThanOrEqual(MODEL_STEP_RETRY.maxAttempts)
  expect(reviewerRequests.length).toBeLessThanOrEqual(
    MODEL_STEP_RETRY.maxAttempts,
  )
  // The reviewer needs the linker's candidate, so the linker asks first.
  expect(gatewaySchemaName(requests[0])).toBe(LINKER_SCHEMA)
  expect(linkerRequests.length + reviewerRequests.length).toBe(requests.length)
  for (const request of linkerRequests) {
    expect(request).toEqual(linkerRequests[0])
  }
  for (const request of reviewerRequests) {
    expect(request).toEqual(reviewerRequests[0])
  }
  expect(evidence.build).toMatchObject({
    state: 'published',
    modelRole: 'MODEL_STRONG',
    modelId: TERRA_MODEL,
    rankedResult: {
      mode: 'full',
      importance: {
        score: 5,
        maxScore: 100,
        completenessPercent: 14,
        supportedFactorCount: 1,
        totalFactorCount: 7,
        hasNearTermPublicDeadline: false,
      },
    },
  })
  expect(evidence.review).toMatchObject({
    state: 'succeeded',
    verdict: 'pass',
    modelId: LUNA_MODEL,
  })
  expect(evidence.links).toHaveLength(2)
  await t.run(async (ctx) => {
    const matches = await ctx.db
      .query('notificationMatches')
      .withIndex('by_follow_id_and_material_change_id', (index) =>
        index.eq('followId', topicFollowId),
      )
      .take(10)
    expect(matches).toHaveLength(2)
    expect(matches.every((match) => match.targetKind === 'topic')).toBe(true)
  })
  expect(evidence.assessments).toEqual([
    expect.objectContaining({
      factor: 'public_assets',
      level: 'low',
      points: 5,
      maxPoints: 20,
    }),
  ])
  expect(evidence.aiCalls).toHaveLength(requests.length)
  expect(
    evidence.aiCalls.filter((call) => call.modelRole === 'MODEL_STRONG'),
  ).toHaveLength(linkerRequests.length)
  expect(
    evidence.aiCalls.filter((call) => call.modelRole === 'MODEL_FAST'),
  ).toHaveLength(reviewerRequests.length)
  expect(evidence.issueVersion).toMatchObject({
    version: 1,
    mode: 'full',
    payload: {
      kind: 'full',
      lifecycleState: 'decided',
      topics: ['Surplus 2016 Crew Cab pickups'],
    },
  })
  const issueEvidence = await t.query(
    internal.operations.issues.readIssueEvidence,
    { issueId: evidence.issue?._id as Id<'issues'> },
  )
  expect(issueEvidence.decisions).toHaveLength(2)
  expect(issueEvidence.build?.candidate?.facts).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        fieldPath: '/summary',
        citationIds: seeded.citationsByRecord.map(
          (record) => record.titleCitationId,
        ),
      }),
    ]),
  )
  expect(issueEvidence.reviewChecks).toHaveLength(candidate.facts.length)
  expect(
    issueEvidence.decisions.every(
      (decision) =>
        decision.versions.length === 2 &&
        decision.changes.some(
          (change) => change.classification === 'decided' && change.material,
        ) &&
        decision.citations.length === 6,
    ),
  ).toBe(true)
  expect(linkerRequests[0]).toMatchObject({
    model: TERRA_MODEL,
    reasoning_effort: 'high',
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'public_parish_issue_candidate_v1', strict: true },
    },
  })
  expect(JSON.stringify(linkerRequests[0].messages)).toContain(
    'copy its corresponding output field exactly, character for character',
  )
  expect(JSON.stringify(linkerRequests[0].messages)).toContain(
    'must state the documented consequence',
  )
  expect(JSON.stringify(linkerRequests[0].messages)).toContain(
    'support every actor, action, outcome, descriptor, date, amount, place, and relationship',
  )
  expect(JSON.stringify(linkerRequests[0].messages)).toContain(
    'cite both the action being considered and the cited outcome or vote',
  )
  expect(JSON.stringify(linkerRequests[0].messages)).toContain(
    'cite an excerpt that names that actor or remove the actor',
  )
  expect(JSON.stringify(linkerRequests[0].messages)).toContain(
    'Cite both the shared subject and the documented action or outcome',
  )
  expect(reviewerRequests[0]).toMatchObject({
    model: LUNA_MODEL,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'public_parish_issue_review_v1', strict: true },
    },
  })
  expect(JSON.stringify(reviewerRequests[0].messages)).not.toContain(
    'SOURCE BEGIN',
  )

  const callsBeforeReplay = requests.length
  const replay = await t.mutation(internal.operations.issues.startIssueBuild, {
    recordIds: [...seeded.recordIds].reverse(),
    trigger: 'manual_issue_build',
  })
  expect(replay).toMatchObject({
    runId: started.runId,
    issueBuildId: started.issueBuildId,
    reused: true,
  })
  expect(fetchMock).toHaveBeenCalledTimes(callsBeforeReplay)
})

test('a generic title-level similarity signal fails before independent review', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded, { genericSignal: true })
  const fetchMock = stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.run?.state).toBe('failed_terminal')
  expect(evidence.build).toMatchObject({
    state: 'failed',
    errorClass: 'issue_candidate_invalid',
  })
  expect(evidence.build?.rawResponseStorageId).toBeDefined()
  expect(evidence.build?.responseHash).toBeDefined()
  expect(evidence.review).toBeNull()
  expect(evidence.issueVersion).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('the home jurisdiction cannot be the only shared signal', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded, { jurisdictionSignal: true })
  const fetchMock = stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.run?.state).toBe('failed_terminal')
  expect(evidence.build).toMatchObject({
    state: 'failed',
    errorClass: 'issue_candidate_invalid',
    errorDetail: expect.stringContaining('government body or jurisdiction'),
  })
  expect(evidence.review).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('a failed issue build can retry the same deterministic input', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const rejectedCandidate = issueCandidate(seeded, { genericSignal: true })
  const acceptedCandidate = issueCandidate(seeded)
  const fetchMock = stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: rejectedCandidate },
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: acceptedCandidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(acceptedCandidate) },
  ])

  const failed = await startAndDrain(t, seeded.recordIds)
  const retried = await startAndDrain(t, seeded.recordIds)
  expect(retried).toMatchObject({ reused: false })
  expect(retried.runId).not.toBe(failed.runId)
  expect(retried.issueBuildId).not.toBe(failed.issueBuildId)

  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: retried.runId },
  )
  expect(evidence.run?.state).toBe('succeeded')
  expect(evidence.build?.state).toBe('published')

  const replay = await t.mutation(internal.operations.issues.startIssueBuild, {
    recordIds: [...seeded.recordIds].reverse(),
    trigger: 'manual_issue_build',
  })
  expect(replay).toMatchObject({
    runId: retried.runId,
    issueBuildId: retried.issueBuildId,
    reused: true,
  })
  expect(fetchMock).toHaveBeenCalledTimes(3)
})

test('a contract-invalid linker response keeps its raw evidence', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  const rationaleFact = candidate.facts.find(
    (fact) => fact.fieldPath === '/importanceFactors/public_assets/rationale',
  )
  if (!rationaleFact) throw new Error('Public-assets rationale fact is missing')
  rationaleFact.value = 'The decisions transfer public pickup trucks.'
  const fetchMock = stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.build).toMatchObject({
    state: 'failed',
    errorClass: 'schema_invalid',
  })
  expect(evidence.build?.rawResponseStorageId).toBeDefined()
  expect(evidence.build?.responseHash).toBeDefined()
  expect(evidence.review).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('a link reason with evidence from only its own record fails before review', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  const firstLinkFact = candidate.facts.find(
    (fact) => fact.fieldPath === '/links/0/reason',
  )
  if (!firstLinkFact) throw new Error('First link fact is missing')
  firstLinkFact.citationIds = [seeded.citationsByRecord[0].titleCitationId]
  const fetchMock = stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.build).toMatchObject({
    state: 'failed',
    errorClass: 'issue_candidate_invalid',
  })
  expect(evidence.review).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('changing a current publication after start closes the build before any model call', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const fetchMock = stubIssueFetch([])
  const started = await t.mutation(internal.operations.issues.startIssueBuild, {
    recordIds: seeded.recordIds,
    trigger: 'manual_issue_build',
  })
  await t.run(async (ctx) => {
    await ctx.db.patch(seeded.recordIds[0], {
      currentPublishedVersionId: undefined,
      currentMode: undefined,
    })
  })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()

  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.run?.state).toBe('failed_terminal')
  expect(evidence.build).toMatchObject({
    state: 'failed',
    errorClass: 'issue_link_step_failed',
  })
  expect(fetchMock).not.toHaveBeenCalled()
})

test('an unsupported importance factor contributes zero without reducing another supported factor', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded, { secondFactor: true })
  const review = issueReview(candidate, {
    '/importanceFactors/public_assets/rationale': 'unsupported',
  })
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: review },
  ])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.issueVersion).toMatchObject({
    mode: 'limited',
    reasonCode: 'secondary_issue_evidence_limited',
    payload: {
      kind: 'limited',
      importance: {
        score: 3,
        supportedFactorCount: 1,
        completenessPercent: 14,
      },
    },
  })
  expect(evidence.assessments).toEqual([
    expect.objectContaining({
      factor: 'service_delivery',
      level: 'low',
      points: 3,
    }),
  ])
})

test('the independent issue reviewer cannot use the linking model', async () => {
  const t = await initTest(TERRA_MODEL)
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  const fetchMock = stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.run?.state).toBe('failed_terminal')
  expect(evidence.review).toMatchObject({
    state: 'failed',
    errorClass: 'issue_review_model_not_independent',
  })
  expect(evidence.issueVersion).toBeNull()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('unsupported core issue evidence writes history without a current pointer', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
    {
      schema: REVIEWER_SCHEMA,
      model: LUNA_MODEL,
      content: issueReview(candidate, { '/summary': 'unsupported' }),
    },
  ])

  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: started.runId },
  )
  expect(evidence.run?.state).toBe('succeeded')
  expect(evidence.build?.state).toBe('withheld')
  expect(evidence.issueVersion).toMatchObject({
    mode: 'withheld',
    reasonCode: 'core_issue_evidence_failed',
    payload: null,
  })
  expect(evidence.issue?.currentVersionId).toBeUndefined()
  expect(evidence.issue?.currentMode).toBeUndefined()
  expect(evidence.links).toHaveLength(0)
  expect(evidence.assessments).toHaveLength(0)
})

test('a published decision refresh creates one new issue version and replays without duplicates', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const firstCandidate = issueCandidate(seeded)
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: firstCandidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(firstCandidate) },
  ])
  const firstStarted = await startAndDrain(t, seeded.recordIds)
  const firstEvidence = await t.query(
    internal.operations.issues.readIssueBuildEvidence,
    { runId: firstStarted.runId },
  )
  const firstResidentIssue = await t.query(
    api.resident.evidence.getPublishedIssue,
    { slug: firstEvidence.issue?.slug as string },
  )
  expect(firstResidentIssue).toMatchObject({
    revision: firstEvidence.issueVersion?._id,
    mode: 'full',
  })
  expect(firstResidentIssue?.links).toHaveLength(2)
  expect(firstResidentIssue?.citations.length).toBeGreaterThan(0)
  expect(JSON.stringify(firstResidentIssue)).not.toContain('reviewId')
  const publishedIssues = await t.query(
    api.resident.evidence.listPublishedIssues,
    {},
  )
  expect(publishedIssues).toEqual([
    expect.objectContaining({
      revision: firstEvidence.issueVersion?._id,
      slug: firstEvidence.issue?.slug,
      decisionCount: 2,
      mode: 'full',
    }),
  ])
  const issueFollowId = await seedGoogleFollow(
    t,
    'issue',
    firstEvidence.issue?.slug as string,
  )
  vi.unstubAllGlobals()

  const refreshedInput = await advanceCurrentVersions(t, seeded, true)
  expect(
    await t.query(api.resident.evidence.listPublishedIssues, {}),
  ).toEqual([])
  const refreshedCandidate = issueCandidate(refreshedInput)
  const refreshFetch = stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: refreshedCandidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(refreshedCandidate) },
  ])
  await t.mutation(internal.operations.issues.refreshLinkedIssues, {
    recordId: seeded.recordIds[0],
  })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()

  const issueEvidence = await t.query(
    internal.operations.issues.readIssueEvidence,
    { issueId: firstEvidence.issue?._id as Id<'issues'> },
  )
  expect(issueEvidence.versions.map((version) => version.version)).toEqual([
    2, 1,
  ])
  expect(issueEvidence.currentVersion?.version).toBe(2)
  expect(refreshFetch).toHaveBeenCalledTimes(2)
  await t.run(async (ctx) => {
    const matches = await ctx.db
      .query('notificationMatches')
      .withIndex('by_follow_id_and_material_change_id', (index) =>
        index.eq('followId', issueFollowId),
      )
      .take(10)
    expect(matches).toHaveLength(2)
  })
  const refreshedResidentIssue = await t.query(
    api.resident.evidence.getPublishedIssue,
    { slug: firstEvidence.issue?.slug as string },
  )
  expect(refreshedResidentIssue?.revision).toBe(
    issueEvidence.currentVersion?._id,
  )
  expect(refreshedResidentIssue?.revision).not.toBe(
    firstResidentIssue?.revision,
  )
  expect(
    await t.query(api.resident.evidence.listPublishedIssues, {}),
  ).toEqual([
    expect.objectContaining({
      revision: refreshedResidentIssue?.revision,
      decisionCount: 2,
    }),
  ])

  await t.mutation(internal.operations.issues.refreshLinkedIssues, {
    recordId: seeded.recordIds[1],
  })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()
  const replayed = await t.query(internal.operations.issues.readIssueEvidence, {
    issueId: firstEvidence.issue?._id as Id<'issues'>,
  })
  expect(replayed.versions).toHaveLength(2)
  expect(refreshFetch).toHaveBeenCalledTimes(2)

  vi.unstubAllGlobals()
  const withheldInput = await advanceCurrentVersions(t, refreshedInput)
  const withheldCandidate = issueCandidate(withheldInput)
  const withheldFetch = stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: withheldCandidate },
    {
      schema: REVIEWER_SCHEMA,
      model: LUNA_MODEL,
      content: issueReview(withheldCandidate, { '/summary': 'unsupported' }),
    },
  ])
  await t.mutation(internal.operations.issues.refreshLinkedIssues, {
    recordId: seeded.recordIds[0],
  })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()
  const withheld = await t.query(internal.operations.issues.readIssueEvidence, {
    issueId: firstEvidence.issue?._id as Id<'issues'>,
  })
  expect(withheld.versions.map((version) => version.version)).toEqual([3, 2, 1])
  expect(withheld.versions[0].mode).toBe('withheld')
  expect(withheld.currentVersion?.version).toBe(2)
  expect(withheldFetch).toHaveBeenCalledTimes(2)

  await t.mutation(internal.operations.issues.refreshLinkedIssues, {
    recordId: seeded.recordIds[1],
  })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()
  const finalReplay = await t.query(
    internal.operations.issues.readIssueEvidence,
    { issueId: firstEvidence.issue?._id as Id<'issues'> },
  )
  expect(finalReplay.versions).toHaveLength(3)
  expect(finalReplay.currentVersion?.version).toBe(2)
  expect(withheldFetch).toHaveBeenCalledTimes(2)
})

test('an extension retains the original issue URL and old members beyond the model window', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const started = await startAndDrain(t, seeded.recordIds)
  const first = await t.query(internal.operations.issues.readIssueBuildEvidence, { runId: started.runId })
  const issueId = first.issue!._id
  const originalSlug = first.issue!.slug
  // Prior accepted members need not be sent back through the model to remain members.
  await t.run(async ctx => {
    const template = first.links[0]
    const record = await ctx.db.get(template.recordId)
    const publication = await ctx.db.get(template.publicationVersionId)
    for (let index = 0; index < 9; index++) {
      const { _id: _recordId, _creationTime: _recordTime, ...recordFields } = record!
      const newRecordId = await ctx.db.insert('decisionRecords', { ...recordFields, recordKey: `retained-${index}`, sourceRecordId: `retained-${index}` })
      const { _id: _publicationId, _creationTime: _publicationTime, ...publicationFields } = publication!
      const newPublicationId = await ctx.db.insert('publicationVersions', { ...publicationFields, recordId: newRecordId })
      await ctx.db.patch(newRecordId, { currentPublishedVersionId: newPublicationId })
      const { _id, _creationTime, ...link } = template
      await ctx.db.insert('issueDecisionLinks', { ...link, recordId: newRecordId, publicationVersionId: newPublicationId })
    }
  })
  vi.unstubAllGlobals()
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const extension = await t.mutation(internal.operations.issues.startIssueBuild, { recordIds: seeded.recordIds, targetIssueId: issueId, trigger: 'decision_published' })
  vi.useFakeTimers()
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()
  const second = await t.query(internal.operations.issues.readIssueBuildEvidence, { runId: extension.runId })
  expect(second.issue?._id).toBe(issueId)
  expect(second.issue?.slug).toBe(originalSlug)
  const members = await t.run(ctx => ctx.db.query('issueDecisionLinks').withIndex('by_issue_version', q => q.eq('issueVersionId', second.issueVersion!._id)).collect())
  expect(members).toHaveLength(11)
})

test('an automatic extension with too many changed members stays visible for attention', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const started = await startAndDrain(t, seeded.recordIds)
  const { proposalId, matches } = await t.run(async ctx => {
    const record = (await ctx.db.get(seeded.recordIds[0]))!
    const { _id, _creationTime, ...fields } = record
    const matches: Id<'decisionRecords'>[] = [seeded.recordIds[1]]
    for (let index = 0; index < 9; index++) matches.push(await ctx.db.insert('decisionRecords', { ...fields, recordKey: `unlinked-${index}`, sourceRecordId: `unlinked-${index}` }))
    const proposalId = await ctx.db.insert('issueLinkProposals', { recordId: record._id, publicationVersionId: record.currentPublishedVersionId!, originRunId: started.runId, state: 'scanning', cursor: null, matchedRecordIds: [], scanned: 0, startedAt: Date.now(), updatedAt: Date.now() })
    return { proposalId, matches }
  })
  expect(await t.mutation(internal.issues.proposals.checkpoint, { proposalId, recordIds: matches, cursor: '', isDone: true, count: matches.length })).toBe(true)
  const proposal = await t.run(ctx => ctx.db.get(proposalId))
  expect(proposal?.state).toBe('ambiguous')
  expect(proposal?.errorClass).toBe('issue_extension_capacity')
  expect(proposal?.issueBuildId).toBeUndefined()
})


test('a proposal reuses an issue refresh that already accepted the same publications', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const started = await startAndDrain(t, seeded.recordIds)
  const proposalId = await t.run(async ctx => {
    const record = (await ctx.db.get(seeded.recordIds[0]))!
    return ctx.db.insert('issueLinkProposals', { recordId: record._id, publicationVersionId: record.currentPublishedVersionId!, originRunId: started.runId, state: 'scanning', cursor: null, matchedRecordIds: [], scanned: 0, startedAt: Date.now(), updatedAt: Date.now() })
  })
  await t.mutation(internal.issues.proposals.checkpoint, { proposalId, recordIds: [seeded.recordIds[1]], cursor: '', isDone: true, count: 1 })
  const proposal = await t.run(ctx => ctx.db.get(proposalId))
  expect(proposal?.issueBuildId).toBe(started.issueBuildId)
  expect(await t.run(ctx => ctx.db.query('issueBuilds').take(10))).toHaveLength(1)
})

test.each([0, 2])('a stale proposal build retries only within its two-attempt bound, prior attempts %s', async retryAttempts => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const started = await startAndDrain(t, seeded.recordIds)
  const ids = await t.run(async ctx => {
    const original = (await ctx.db.get(started.issueBuildId))!
    const { _id, _creationTime, ...fields } = original
    const failedBuildId = await ctx.db.insert('issueBuilds', { ...fields, idempotencyKey: `${fields.idempotencyKey}:stale`, state: 'failed', errorClass: 'workflow_failed', errorDetail: 'issue_extension_stale' })
    const record = (await ctx.db.get(seeded.recordIds[0]))!
    const id = await ctx.db.insert('issueLinkProposals', { recordId: record._id, publicationVersionId: record.currentPublishedVersionId!, originRunId: started.runId, state: 'proposed', issueBuildId: failedBuildId, retryAttempts, cursor: null, matchedRecordIds: [seeded.recordIds[1]], scanned: 1, startedAt: Date.now(), updatedAt: Date.now() })
    return { failedBuildId, id }
  })
  await t.mutation(internal.issues.proposals.settleBuild, { issueBuildId: ids.failedBuildId, paginationOpts: { numItems: 25, cursor: null } })
  const proposal = (await t.run(ctx => ctx.db.get(ids.id)))!
  expect(proposal.state).toBe(retryAttempts === 0 ? 'scanning' : 'failed')
  expect(proposal.retryAttempts).toBe(retryAttempts === 0 ? 1 : 2)
  if (retryAttempts === 0) {
    // The concurrent winner already contains the accepted publications. Reuse it
    // without calling a provider or appending another issue version.
    await t.mutation(internal.issues.proposals.retryCheckpoint, { proposalId: ids.id })
    const retried = await t.run(ctx => ctx.db.get(ids.id))
    expect(retried?.state).toBe('proposed')
    expect(retried?.issueBuildId).toBe(started.issueBuildId)
  }
  await t.mutation(internal.issues.proposals.settleBuild, { issueBuildId: ids.failedBuildId, paginationOpts: { numItems: 25, cursor: null } })
  expect((await t.run(ctx => ctx.db.get(ids.id)))?.retryAttempts).toBe(retryAttempts === 0 ? 1 : 2)
})

test('an interrupted scan resumes accepted matches without duplicating the published issue', async () => {
  const t = await initTest()
  vi.stubEnv('SOURCE_MONITORING_ENABLED', 'true')
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const started = await startAndDrain(t, seeded.recordIds)
  const proposalId = await t.run(ctx => ctx.db.insert('issueLinkProposals', { recordId: seeded.recordIds[0], publicationVersionId: seeded.currentVersionIds[0], originRunId: started.runId, state: 'pending', scanComplete: true, cursor: 'accepted-cursor', matchedRecordIds: [seeded.recordIds[1]], scanned: 10, scanPages: 1, errorClass: 'monitoring_daily_limit', retryAt: 0, recoveryAttempts: 2, startedAt: Date.now(), updatedAt: Date.now() }))
  vi.useFakeTimers()
  await t.mutation(internal.issues.proposals.recover, {})
  await t.finishAllScheduledFunctions(vi.runAllTimers)
  vi.useRealTimers()
  const proposal = await t.run(ctx => ctx.db.get(proposalId))
  expect(proposal).toMatchObject({ state: 'proposed', issueBuildId: started.issueBuildId, scanned: 10, recoveryAttempts: 2, cursor: 'accepted-cursor' })
  expect(await t.run(ctx => ctx.db.query('issueBuilds').collect())).toHaveLength(1)
})

test.each([0, 2])('malformed issue builds retry at most twice, prior attempts %s', async recoveryAttempts => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([{ schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate }, { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) }])
  const started = await startAndDrain(t, seeded.recordIds)
  const proposalId = await t.run(async ctx => {
    await ctx.db.patch(started.issueBuildId, { state: 'failed', errorClass: 'schema_invalid' })
    return ctx.db.insert('issueLinkProposals', { recordId: seeded.recordIds[0], publicationVersionId: seeded.currentVersionIds[0], originRunId: started.runId, state: 'proposed', issueBuildId: started.issueBuildId, cursor: '', matchedRecordIds: [seeded.recordIds[1]], scanned: 1, recoveryAttempts, startedAt: Date.now(), updatedAt: Date.now() })
  })
  await t.mutation(internal.issues.proposals.settleBuild, { issueBuildId: started.issueBuildId, paginationOpts: { numItems: 25, cursor: null } })
  expect(await t.run(ctx => ctx.db.get(proposalId))).toMatchObject({ state: recoveryAttempts === 0 ? 'pending' : 'failed', errorClass: 'schema_invalid', scanComplete: true })
})

test('a paused deployment leaves proposal recovery dormant and retry requires the owner', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const originRunId = await t.run(async ctx => (await ctx.db.get(seeded.currentVersionIds[0]))!.runId)
  const proposalId = await t.run(ctx => ctx.db.insert('issueLinkProposals', { recordId: seeded.recordIds[0], publicationVersionId: seeded.currentVersionIds[0], originRunId, state: 'pending', cursor: null, matchedRecordIds: [], scanned: 0, retryAt: 0, startedAt: 1, updatedAt: 1 }))
  vi.stubEnv('SOURCE_MONITORING_ENABLED', 'false')
  await t.mutation(internal.issues.proposals.recover, {})
  expect((await t.run(ctx => ctx.db.get(proposalId)))?.state).toBe('pending')
  await expect(t.mutation(api.issues.proposals.retry, { proposalId })).rejects.toThrow()
})


test('selected parish issues survive newer issue rows in another parish', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) },
  ])
  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(internal.operations.issues.readIssueBuildEvidence, { runId: started.runId })
  await t.run(async ctx => {
    const record = await ctx.db.get(seeded.recordIds[0])
    const body = await ctx.db.get(record!.governmentBodyId)
    await ctx.db.patch(body!.jurisdictionId, { slug: 'lafayette-parish' })
  })
  const original = await t.query(api.resident.evidence.listPublishedIssues, {})
  expect(original).toHaveLength(1)
  await t.run(async ctx => {
    const jurisdictionId = await ctx.db.insert('jurisdictions', {
      name: 'East Baton Rouge Parish', slug: 'east-baton-rouge-parish',
      type: 'parish', state: 'LA', publicStatus: 'supported',
    })
    const governmentBodyId = await ctx.db.insert('governmentBodies', {
      jurisdictionId, name: 'Metropolitan Council', slug: 'metro',
      bodyType: 'parish_council', publicStatus: 'supported',
    })
    for (let n = 0; n < 25; n++) await ctx.db.insert('issues', {
      issueKey: `newer-${n}`, slug: `newer-${n}`, governmentBodyId,
      // Stale publications must not enter the selected parish or bypass projection.
      currentVersionId: evidence.issueVersion!._id, currentMode: 'full',
      createdAt: Date.now() + n + 1000, updatedAt: Date.now() + n + 1000,
    })
  })
  expect(await t.query(api.resident.evidence.listPublishedIssues, {})).toEqual(original)
  expect(await t.query(api.resident.evidence.listPublishedIssues, { areas: ['lafayette-parish'] })).toEqual(original)
  expect(await t.query(api.resident.evidence.listPublishedIssues, { areas: ['rapides-parish'] })).toEqual([])
  expect(await t.query(api.resident.evidence.listPublishedIssues, { areas: ['lafayette-parish', 'lafayette-parish'] })).toEqual(original)
  expect(await t.query(api.resident.evidence.listPublishedIssues, { areas: ['lafayette-parish'], bodies: [original[0].bodyName, original[0].bodyName, 'Pineville City Council'] })).toEqual(original)
  expect(await t.query(api.resident.evidence.listPublishedIssues, { areas: ['lafayette-parish'], bodies: ['Pineville City Council'] })).toEqual([])
  expect(await t.query(api.resident.evidence.listPublishedIssues, { areas: ['rapides-parish'], bodies: [original[0].bodyName] })).toEqual([])

})

test('Home leads with the strongest cited consequence and keeps its citations', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) },
  ])
  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(internal.operations.issues.readIssueBuildEvidence, { runId: started.runId })

  const [home] = await t.query(api.resident.evidence.listPublishedIssues, { today: '2026-09-12' })
  expect(home).toMatchObject({
    slug: evidence.issue?.slug,
    acceptedAt: evidence.issueVersion?.createdAt,
    coverageStatus: 'validating',
    whyItMatters: {
      factor: 'public_assets',
      text: 'The decisions transfer two surplus public pickup trucks.',
    },
  })
  expect(home.whyItMatters?.citationIds.length).toBeGreaterThan(0)
  const published = await t.query(api.resident.evidence.getPublishedIssue, { slug: home.slug })
  const publishedIds = new Set(published?.citations.map((citation) => citation.id))
  for (const id of home.whyItMatters?.citationIds ?? []) expect(publishedIds.has(id)).toBe(true)
  expect(published?.factors.find((factor) => factor.factor === 'public_assets')).toMatchObject({
    points: 5,
  })
  expect(published?.importanceScore).toBe(5)
})

test('an issue whose consequence no longer cites current evidence stays off Home but remains published', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) },
  ])
  const started = await startAndDrain(t, seeded.recordIds)
  const evidence = await t.query(internal.operations.issues.readIssueBuildEvidence, { runId: started.runId })
  const slug = evidence.issue?.slug as string
  expect(await t.query(api.resident.evidence.listPublishedIssues, {})).toHaveLength(1)

  // The consequence factor ends up citing a superseded publication version.
  await t.run(async (ctx) => {
    const citations = await ctx.db.query('citations').take(100)
    const retired = citations.find(
      (citation) => !seeded.currentVersionIds.includes(citation.publicationVersionId),
    )
    expect(retired).toBeDefined()
    for (const assessment of evidence.assessments) {
      await ctx.db.patch(assessment._id, { citationIds: [retired!._id] })
    }
  })

  const published = await t.query(api.resident.evidence.getPublishedIssue, { slug })
  expect(published).toMatchObject({ mode: 'full', nextKnownAction: null })
  expect(published?.factors.every((factor) => factor.citationIds.length === 0)).toBe(true)
  expect(await t.query(api.resident.evidence.listPublishedIssues, { today: '2026-09-12' })).toEqual([])
  expect(await t.query(api.resident.evidence.listPublishedIssues, {})).toEqual([])
})


test('Home selects older consequences beyond forty newer issues and repairs legacy scores', async () => {
  const t = await initTest()
  const seeded = await seedIssueInput(t)
  const candidate = issueCandidate(seeded)
  stubIssueFetch([
    { schema: LINKER_SCHEMA, model: TERRA_MODEL, content: candidate },
    { schema: REVIEWER_SCHEMA, model: LUNA_MODEL, content: issueReview(candidate) },
  ])
  await startAndDrain(t, seeded.recordIds)
  const original = (await t.query(api.resident.evidence.listPublishedIssues, {}))[0]
  const before = await t.run(async ctx => {
    const issue = (await ctx.db.query('issues').withIndex('by_slug', q => q.eq('slug', original.slug)).unique())!
    const version = (await ctx.db.get(issue.currentVersionId!))!
    expect(issue.currentImportanceScore).toBe(version.payload!.importance.score)
    const links = await ctx.db.query('issueDecisionLinks').withIndex('by_issue_version', q => q.eq('issueVersionId', version._id)).take(10)
    const factors = await ctx.db.query('importanceAssessments').withIndex('by_issue_version_and_factor', q => q.eq('issueVersionId', version._id)).take(8)
    for (let n = 0; n < 121; n++) {
      const mode = n % 2 === 0 ? 'full' : 'limited'
      const issueId = await ctx.db.insert('issues', {
        issueKey: `routine-${n}`, slug: `routine-${n}`, governmentBodyId: issue.governmentBodyId,
        currentMode: mode, currentImportanceScore: 1,
        createdAt: issue.createdAt + n + 1000, updatedAt: issue.updatedAt + n + 1000,
      })
      const { _id, _creationTime, ...versionFields } = version
      const versionId = await ctx.db.insert('issueVersions', {
        ...versionFields, issueId, mode,
        payload: { ...version.payload!, kind: mode, importance: { ...version.payload!.importance, score: 1 } },
      })
      await ctx.db.patch(issueId, { currentVersionId: versionId })
      for (const link of links) {
        const { _id: _linkId, _creationTime: _linkCreated, ...fields } = link
        await ctx.db.insert('issueDecisionLinks', { ...fields, issueId, issueVersionId: versionId })
      }
      for (const factor of factors) {
        const { _id: _factorId, _creationTime: _factorCreated, ...fields } = factor
        await ctx.db.insert('importanceAssessments', { ...fields, issueId, issueVersionId: versionId })
      }
    }
    return issue
  })
  expect((await t.query(api.resident.evidence.listPublishedIssues, {}))[0].slug).toBe(original.slug)

  // Equal-score candidates must use accepted-version dates at the cutoff,
  // even when their issue metadata was updated more recently.
  await t.run(async ctx => {
    for (const issue of await ctx.db.query('issues').take(150)) {
      if (issue._id === before._id) continue
      const accepted = (await ctx.db.get(issue.currentVersionId!))!
      await ctx.db.patch(issue._id, { currentImportanceScore: before.currentImportanceScore!, currentAcceptedAt: 0 })
      await ctx.db.patch(accepted._id, {
        createdAt: 0,
        payload: { ...accepted.payload!, importance: { ...accepted.payload!.importance, score: before.currentImportanceScore! } },
      })
    }
  })
  expect((await t.query(api.resident.evidence.listPublishedIssues, {}))[0].slug).toBe(original.slug)

  // Migration copies scores from current accepted versions and leaves dates and
  // versions intact. Repeating it is a no-op, including for withheld candidates.
  await t.run(async ctx => {
    for (const issue of await ctx.db.query('issues').take(150)) {
      await ctx.db.patch(issue._id, { currentImportanceScore: undefined })
    }
  })
  const repair = await t.mutation(internal.resident.evidence.backfillImportanceScores, {})
  expect(repair).toEqual({ updated: 100, done: false })
  expect(await t.mutation(internal.resident.evidence.backfillImportanceScores, {})).toEqual({ updated: 22, done: true })
  expect(await t.mutation(internal.resident.evidence.backfillImportanceScores, {})).toEqual({ updated: 0, done: true })
  const after = await t.run(ctx => ctx.db.get(before._id))
  expect(after).toEqual(before)
  expect((await t.query(api.resident.evidence.listPublishedIssues, {}))[0].slug).toBe(original.slug)
})
