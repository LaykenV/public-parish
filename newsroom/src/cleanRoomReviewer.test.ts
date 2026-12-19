// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  ConvexNewsroomClient,
  ReviewerClient,
  WriterClient,
} from './convexClient.js'
import {
  computeContentHash,
  computeEvidenceHash,
  computePayloadHash,
} from './hash.js'
import { BulkTierRunner } from './models/bulkTier.js'
import {
  V3_CANDIDATE_JSON_SCHEMA,
  validateCandidateShape,
} from './models/candidateSchema.js'
import {
  reviewAndAttestCandidate,
  ReviewerDaemon,
} from './models/cleanRoomReviewer.js'
import {
  buildSanitizedCliEnv,
  ClaudeCodeRunner,
  CodexCliRunner,
} from './models/frontierTier.js'
import {
  normalizeProviderFamily,
  selectCleanRoomReviewer,
} from './models/provider.js'
import type { ModelRunner, StructuredModelRequest } from './models/provider.js'
import type {
  ArchivedSourceDocument,
  ProviderFamily,
  StagedReviewItem,
  V3CandidatePayload,
} from './types.js'
import { SubscriptionExtractionError } from './models/subscriptionCodex.js'
import { ingestArchivedDocument } from './workflows/ingestDoc.js'

function createMockRunner(
  provider: string,
  model: string,
  providerFamily: ProviderFamily,
  handler: (req: StructuredModelRequest) => unknown,
): ModelRunner {
  return {
    provider,
    model,
    providerFamily,
    async runStructured<T>(request: StructuredModelRequest) {
      const data = handler(request) as T
      return {
        data,
        model,
        provider,
        providerFamily,
        rawText: JSON.stringify(data),
      }
    },
  }
}

describe('clean-room reviewer, provider isolation, CLI stdin sandboxing, and schema validation', () => {
  const archivedText =
    'Page 4: On May 19, 2026, the Parish Council adopted Ordinance 2026-14 approving $2,500,000 for road paving by a 5-0 vote.'
  const contentHash = computeContentHash(archivedText)
  const archivedDoc: ArchivedSourceDocument = {
    sourceDocumentId: 'doc_minutes_42',
    bodySlug: 'orleans-council',
    docKind: 'minutes',
    sourceBasis: 'official_record',
    title: 'Council Minutes 2026-05-19',
    url: 'https://council.example.gov/minutes/2026-05-19.pdf',
    publishedDate: '2026-05-20',
    fetchedAt: 1_780_000_000_000,
    contentHash,
    extractedText: archivedText,
  }

  const baseCandidate: V3CandidatePayload = {
    matterKey: 'orleans-council:ord-2026-14',
    slug: 'orleans-road-paving-2026-14',
    bodySlug: 'orleans-council',
    jurisdictionSlug: 'orleans-parish',
    category: 'contracts_spending',
    title: 'Council approves $2.5M road paving ordinance',
    plainSummary:
      'The council passed Ordinance 2026-14 for $2.5 million in paving.',
    proposedState: 'outcome_verified',
    eventKind: 'adopted',
    eventDay: '2026-05-19',
    anchorType: 'ordinance',
    anchorValue: 'Ordinance 2026-14',
    sourceBasis: 'official_record',
    citations: [
      {
        id: 'c1',
        sourceDocumentId: archivedDoc.sourceDocumentId,
        contentHash: archivedDoc.contentHash,
        quote:
          'adopted Ordinance 2026-14 approving $2,500,000 for road paving by a 5-0 vote.',
        locator: 'Page 4',
        url: archivedDoc.url,
        docKind: 'minutes',
      },
    ],
    visualBlocks: [
      {
        kind: 'money_breakdown',
        title: 'Road Paving Funding',
        items: [
          {
            label: 'Road paving',
            amountUsd: 2_500_000,
            amountDisplay: '$2.5M',
            phase: 'budgeted',
            citationId: 'c1',
          },
        ],
      },
    ],
    priorityScore: 82,
    priorityRationale: 'Multi-million dollar infrastructure vote.',
    alertRecommended: true,
    trackerSlugs: [],
    writerModel: 'claude-code',
    writerProvider: 'anthropic',
    harnessVersion: 'v3.0.0',
  }

  it.each([
    ['voted 5-0', 'Motion carried.', 'rejected'],
    ['passed 5–0', 'Motion carried 5 to 0.', 'approved'],
    ['a 5-0 vote', 'Motion carried with 5 yeas, 0 nays.', 'approved'],
    ['approved by a vote of 5 to 0', 'Motion carried 4-1.', 'rejected'],
    ['voted 5-0', 'Ordinance 2026-05-01 was adopted.', 'rejected'],
    ['passed Ordinance 26-14', 'Ordinance 26-14 was adopted.', 'approved'],
  ])('checks prose against the cited excerpt even when Muse approves (%s / %s)', async (claim, quote, verdict) => {
    const text = quote + '\nThe council voted 5-0 on another item.'
    const hash = computeContentHash(text)
    const review = await reviewWithApproval(
      { ...archivedDoc, extractedText: text, contentHash: hash },
      {
        ...baseCandidate,
        plainSummary: 'Council ' + claim + '.',
        citations: [{ ...baseCandidate.citations[0], contentHash: hash, quote }],
      },
    )
    expect(review.verdict).toBe(verdict)
  })

  it.each([
    ['Draft', 'Minutes say the board voted 5-0.', 'awaiting_record', 'rejected'],
    ['DRAFT MINUTES', 'Draft minutes report a 5-0 vote.', 'outcome_verified', 'rejected'],
    ['Draft', 'Draft minutes report a 5-0 vote.', 'awaiting_record', 'approved'],
    ['The board reviewed a draft ordinance.', 'Minutes report a 5-0 vote.', 'outcome_verified', 'approved'],
  ] as const)('distinguishes draft minutes from a draft proposal (%s, %s, %s)', async (marker, plainSummary, proposedState, verdict) => {
    const text = archivedText + '\n' + marker
    const hash = computeContentHash(text)
    const review = await reviewWithApproval(
      { ...archivedDoc, extractedText: text, contentHash: hash },
      {
        ...baseCandidate,
        plainSummary,
        proposedState,
        citations: [{ ...baseCandidate.citations[0], contentHash: hash }],
      },
    )
    expect(review.verdict).toBe(verdict)
  })

  async function reviewWithApproval(doc: ArchivedSourceDocument, candidate: V3CandidatePayload) {
    const reviewer = createMockRunner('meta', 'muse', 'meta', () => ({
      verdict: 'approved', issues: [], matterLinkConfirmed: true,
    }))
    return reviewAndAttestCandidate(
      { candidate, archivedEvidenceDocs: [doc] },
      {
        reviewers: [reviewer],
        reviewerClient: { attest: async () => ({ attestationId: 'local' }) },
        harnessVersion: candidate.harnessVersion,
      },
    )
  }

  it.each([
    ['Discussion and possible vote on a rule', 'Commission scheduled a vote', 'Commission listed a possible vote', 'status_mismatch'],
    ['Annex Tract D and Tract F-2', 'City considered two tracts', 'City considered Tract D and Tract F-2', 'figure_mismatch'],
  ])('sends an unsupported title through repair and independent review (%s)', async (quote, title, corrected, code) => {
    const text = 'May 19, 2026 agenda. ' + quote
    const doc = {
      ...archivedDoc, docKind: 'agenda' as const, title: 'May 19 agenda',
      extractedText: text, contentHash: computeContentHash(text),
    }
    const draft = {
      ...baseCandidate, title, plainSummary: 'The May 19 agenda listed the proposal.',
      proposedState: 'awaiting_record', eventKind: 'notice', priorityScore: 30,
      priorityRationale: 'Local proposal', alertRecommended: false, visualBlocks: [],
      citations: [{ ...baseCandidate.citations[0], docKind: doc.docKind, quote: text, contentHash: doc.contentHash }],
    }
    const writer = createMockRunner('openai', 'gpt-6.3-astra', 'openai', req => {
      expect(req.systemPrompt).toContain('vote was only possible')
      expect(req.systemPrompt).toContain('Avoid "vote for"')
      expect(req.systemPrompt).toContain('every count')
      if (req.schemaName === 'public_parish_bulk_ingest') {
        return { needsEscalation: false, items: [{ confidence: 1, candidate: draft }] }
      }
      expect(req.schemaName).toBe('public_parish_frontier_repair')
      expect(JSON.parse(req.userPrompt).reviewIssues[0].code).toBe(code)
      return { items: [{ ...draft, title: corrected }] }
    })
    const reviewed: string[] = []
    const reviewer = createMockRunner('meta', 'muse', 'meta', req => {
      expect(req.systemPrompt).toContain('Check the title independently')
      expect(req.systemPrompt).toContain('spelled-out numbers')
      const candidate = JSON.parse(req.userPrompt).candidate
      reviewed.push(candidate.title)
      const issues = candidate.title === corrected ? [] : [
        { code, field: 'title', severity: 'error', message: 'Title exceeds the evidence' },
      ]
      return { verdict: issues.length ? 'rejected' : 'approved', matterLinkConfirmed: false, notes: '', issues }
    })
    const submitCandidate = vi.fn(async () => ({ outcome: 'accepted' as const, reasons: [] }))
    await ingestArchivedDocument(
      { document: doc, sourceDocumentId: doc.sourceDocumentId, jobId: 'title', leaseToken: 'lease' },
      {
        writerClient: { getDoc: async () => ({ document: doc }), listMatters: async () => ({ matters: [] }), submitCandidate },
        bulkRunner: writer, frontierRunner: writer, reviewers: [reviewer],
        reviewerClient: { attest: async () => ({ attestationId: 'local' }) }, harnessVersion: 'v3.0.0',
      },
    )
    expect(reviewed).toEqual([title, corrected])
    expect(submitCandidate).toHaveBeenCalledTimes(1)
    expect(submitCandidate).toHaveBeenCalledWith(expect.objectContaining({
      candidate: expect.objectContaining({ title: corrected }),
    }))
  })

  it('flags missing archive locators before paying for a model call', async () => {
    const doc = {...archivedDoc, extractedText: archivedText.repeat(10)}
    const writer = createMockRunner('openai', 'gpt-6.3-astra', 'openai', () => { throw Error('unexpected model call') })
    await expect(ingestArchivedDocument(
      { document:doc, sourceDocumentId:doc.sourceDocumentId, jobId:'missing', leaseToken:'lease' },
      {writerClient:{getDoc:async()=>({document:doc}),listMatters:async()=>({matters:[]}),
        submitCandidate:vi.fn()},bulkRunner:writer,harnessVersion:'v3.0.0'},
    )).rejects.toThrow(/Reparse/)
  })

  it.each([false, true])('reviews each matter once with the full archive after a batch failure (%s)', async (split) => {
    const extractedText = '[[Page 1]]\n' + archivedText + ' '.repeat(60_001) + '\n[[Page 2]]\nLast ordinance'
    const doc = { ...archivedDoc, extractedText, contentHash: computeContentHash(extractedText) }
    const topics = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
    const batches: string[][] = []
    const writer = createMockRunner('openai', 'gpt-6.3-astra', 'openai', req => {
      const data = JSON.parse(req.userPrompt)
      if (req.schemaName === 'public_parish_decision_inventory') {
        expect(req.systemPrompt).toContain('Never turn a list into a count')
        expect(data.text).toContain('Last ordinance')
        return {items: [...topics, 'one']}
      }
      expect(data.document.text).toContain('Last ordinance')
      const requested: string[] = data.requestedTopics
      batches.push(requested)
      if (split && requested[0] === 'five' && requested.length > 1) {
        throw new SubscriptionExtractionError()
      }
      return {needsEscalation:false, items: requested.map(topic => ({
        confidence: 1,
        candidate: {...baseCandidate, matterKey:'orleans:' + topic,
          slug: 'test-' + topic, citations: baseCandidate.citations.map(c => ({...c,contentHash:doc.contentHash}))},
      }))}
    })
    const reviewer = createMockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
      verdict: 'approved', matterLinkConfirmed:true, notes:'Verified.', issues:[],
    }))
    const submitCandidate = vi.fn(async () => ({ outcome: 'accepted' as const, reasons: [] }))
    const result = await ingestArchivedDocument(
      { sourceDocumentId: doc.sourceDocumentId, document: doc, jobId:'inventory', leaseToken:'lease' },
      {writerClient:{getDoc:async()=>({document:doc}),listMatters:async()=>({matters:[]}),submitCandidate},
       reviewerClient:{attest:async()=>({attestationId:'attested'})},
       bulkRunner:writer,frontierRunner:writer,reviewers:[reviewer],harnessVersion:'v3.0.0'},
    )
    expect(batches).toEqual([
      topics.slice(0,4), topics.slice(4,8),
      ...(split ? [['five','six'], ['five'], ['six'], ['seven','eight']] : []),
      ['nine'],
    ])
    expect(result.indexedTopicCount).toBe(topics.length)
    expect(result.unresolvedEscalations).toEqual([])
    expect(result.disposition.submittedCount).toBe(topics.length)
    expect(result.processed.map(item => item.matterKey)).toEqual(topics.map(t => 'orleans:' + t))
    expect(submitCandidate).toHaveBeenCalledTimes(topics.length)
  })

  it.each([
    { topics: ['one'], error: new SubscriptionExtractionError() },
    { topics: [], error: new SubscriptionExtractionError() },
    { topics: ['one', 'two'], error: new Error('Other provider 502') },
  ])('propagates a non-splittable error without submitting a partial packet ($topics)', async ({ topics, error }) => {
    const extractedText = '[[Page 1]]\n' + archivedText.repeat(10)
    const doc = { ...archivedDoc, extractedText, contentHash: computeContentHash(extractedText) }
    const submitCandidate = vi.fn()
    let attempts = 0
    const writer = createMockRunner('openai', 'gpt-6.3-astra', 'openai', req => {
      if (req.schemaName === 'public_parish_decision_inventory') return { items: topics }
      attempts++
      throw error
    })
    await expect(ingestArchivedDocument(
      { document: doc, sourceDocumentId: doc.sourceDocumentId, jobId: 'batch', leaseToken: 'lease' },
      { writerClient: { getDoc: async () => ({ document: doc }), listMatters: async () => ({ matters: [] }), submitCandidate },
        bulkRunner: writer, harnessVersion: 'v3.0.0' },
    )).rejects.toBe(error)
    expect(attempts).toBe(1)
    expect(submitCandidate).not.toHaveBeenCalled()
  })

  it('emits canonical gate-accepted provider names across BulkTierRunner, ClaudeCodeRunner, and CodexCliRunner', async () => {
    const deepseekBulk = new BulkTierRunner({
      apiKey: 'test-key',
      model: 'deepseek/deepseek-v4-flash',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            model: 'deepseek/deepseek-v4-flash',
            choices: [{ message: { content: '{"items":[]}' } }],
          }),
          { status: 200 },
        ),
    })
    expect(deepseekBulk.provider).toBe('deepseek')
    expect(deepseekBulk.providerFamily).toBe('deepseek')

    const metaBulk = new BulkTierRunner({
      apiKey: 'test-key',
      model: 'meta/muse-ember-1.1',
      provider: 'openrouter:meta',
    })
    expect(metaBulk.provider).toBe('meta')
    expect(metaBulk.providerFamily).toBe('meta')

    const claude = new ClaudeCodeRunner({
      executor: async () => ({
        stdout: JSON.stringify({ result: '{"ok":true}' }),
        stderr: '',
        exitCode: 0,
      }),
    })
    expect(claude.provider).toBe('anthropic')
    expect(claude.providerFamily).toBe('anthropic')

    const codex = new CodexCliRunner({
      executor: async () => ({
        stdout: '{"ok":true}',
        stderr: '',
        exitCode: 0,
      }),
    })
    expect(codex.provider).toBe('openai')
    expect(codex.providerFamily).toBe('openai')

    // normalizeProviderFamily still supports legacy prefixed/CLI names cleanly.
    expect(normalizeProviderFamily('openrouter:deepseek')).toBe('deepseek')
    expect(normalizeProviderFamily('openrouter:meta')).toBe('meta')
    expect(normalizeProviderFamily('codex-cli')).toBe('openai')
    expect(normalizeProviderFamily('claude-code')).toBe('anthropic')
    expect(normalizeProviderFamily('google')).toBe('google')
  })

  it('pipes >200 KiB prompts exclusively via stdin with zero argv bloat and locked-down CLI sandbox flags', async () => {
    const hugePrompt = `MINUTES PACKET: ${'A'.repeat(220_000)}`
    let claudeReqArgs: string[] = []
    let claudeStdinLength = 0

    const claudeRunner = new ClaudeCodeRunner({
      executor: async (req) => {
        claudeReqArgs = req.args
        claudeStdinLength = req.stdin.length
        expect(req.env.V3_NEWSROOM_TOKEN).toBeUndefined()
        expect(req.env.V3_REVIEWER_TOKEN).toBeUndefined()
        return {
          stdout: JSON.stringify({ result: '{"ok":true}' }),
          stderr: '',
          exitCode: 0,
        }
      },
    })

    const claudeRes = await claudeRunner.runStructured<{ ok: boolean }>({
      systemPrompt: 'Extract civic matters.',
      userPrompt: hugePrompt,
      schemaName: 'large_packet',
      jsonSchema: { type: 'object' },
    })

    expect(claudeRes.data.ok).toBe(true)
    expect(claudeRes.provider).toBe('anthropic')
    expect(claudeStdinLength).toBeGreaterThan(220_000)
    expect(claudeReqArgs).toEqual([
      '-p',
      '--output-format',
      'json',
      '--tools',
      '',
    ])
    expect(claudeReqArgs.join(' ').length).toBeLessThan(200)
    expect(claudeReqArgs.join(' ')).not.toContain('MINUTES PACKET')

    let codexReqArgs: string[] = []
    let codexStdinLength = 0

    const codexRunner = new CodexCliRunner({
      executor: async (req) => {
        codexReqArgs = req.args
        codexStdinLength = req.stdin.length
        return {
          stdout: '{"ok":true}',
          stderr: '',
          exitCode: 0,
        }
      },
    })

    const codexRes = await codexRunner.runStructured<{ ok: boolean }>({
      systemPrompt: 'Extract civic matters.',
      userPrompt: hugePrompt,
      schemaName: 'large_packet',
      jsonSchema: { type: 'object' },
    })

    expect(codexRes.data.ok).toBe(true)
    expect(codexRes.provider).toBe('openai')
    expect(codexStdinLength).toBeGreaterThan(220_000)
    expect(codexReqArgs).toContain('exec')
    expect(codexReqArgs).toContain('--sandbox')
    expect(codexReqArgs).toContain('read-only')
    expect(codexReqArgs.at(-1)).toBe('-')
    expect(codexReqArgs.join(' ').length).toBeLessThan(200)
    expect(codexReqArgs.join(' ')).not.toContain('MINUTES PACKET')
  })

  it('enforces split writer vs reviewer credential isolation end-to-end (WriterClient + ReviewerDaemon)', async () => {
    const authByEndpoint = new Map<string, string[]>()
    const stagedReviews: StagedReviewItem[] = []
    const attestations = new Map<
      string,
      {
        attestationId: string
        verdict: 'approved' | 'rejected'
        reviewerProvider: string
        reviewerModel: string
        matterLinkConfirmed: boolean
        notes: string
      }
    >()
    let submittedPayload: Record<string, unknown> | undefined

    const sharedServerFetch: typeof globalThis.fetch = vi.fn(
      async (input, init) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url
        const path = new URL(url).pathname
        const auth = new Headers(init?.headers).get('authorization') ?? ''
        const existing = authByEndpoint.get(path) ?? []
        existing.push(auth)
        authByEndpoint.set(path, existing)

        const body = JSON.parse(String(init?.body ?? '{}')) as Record<
          string,
          unknown
        >

        if (path === '/api/v3/newsroom/stage-review') {
          expect(auth).toBe('Bearer writer-only-token-1234567890')
          stagedReviews.push({
            reviewId: 'rev_1',
            payloadHash: String(body.payloadHash),
            evidenceHash: String(body.evidenceHash),
            candidate: body.candidate as V3CandidatePayload,
            jobId: String(body.jobId),
            bodySlug: String(body.bodySlug),
          })
          return new Response(
            JSON.stringify({ reviewId: 'rev_1', status: 'pending' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }

        if (path === '/api/v3/newsroom/claim-review') {
          expect(auth).toBe('Bearer reviewer-only-token-abcdef1234')
          const next = stagedReviews.splice(0, 1)
          return new Response(JSON.stringify({ reviews: next }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }

        if (path === '/api/v3/newsroom/doc') {
          return new Response(JSON.stringify({ document: archivedDoc }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }

        if (path === '/api/v3/newsroom/matters') {
          return new Response(JSON.stringify({ matters: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }

        if (path === '/api/v3/newsroom/attest') {
          expect(auth).toBe('Bearer reviewer-only-token-abcdef1234')
          const key = `${String(body.payloadHash)}:${String(body.evidenceHash)}`
          attestations.set(key, {
            attestationId: 'att_split_1',
            verdict: body.verdict as 'approved' | 'rejected',
            reviewerProvider: String(body.reviewerProvider),
            reviewerModel: String(body.reviewerModel),
            matterLinkConfirmed: Boolean(body.matterLinkConfirmed),
            notes: String(body.notes),
          })
          return new Response(
            JSON.stringify({ attestationId: 'att_split_1' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }

        if (path === '/api/v3/newsroom/review-status') {
          expect(auth).toBe('Bearer writer-only-token-1234567890')
          const key = `${String(body.payloadHash)}:${String(body.evidenceHash)}`
          const att = attestations.get(key)
          if (!att) {
            return new Response(JSON.stringify({ status: 'pending' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }
          return new Response(
            JSON.stringify({
              status: att.verdict,
              verdict: att.verdict,
              attestationId: att.attestationId,
              reviewerProvider: att.reviewerProvider,
              reviewerModel: att.reviewerModel,
              matterLinkConfirmed: att.matterLinkConfirmed,
              notes: att.notes,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }

        if (path === '/api/v3/newsroom/submit') {
          expect(auth).toBe('Bearer writer-only-token-1234567890')
          submittedPayload = body
          return new Response(
            JSON.stringify({
              outcome: 'accepted',
              accepted: true,
              matterId: 'mat_split_1',
              eventId: 'evt_split_1',
              reasons: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }

        throw new Error(`Unexpected endpoint: ${path}`)
      },
    )

    // Writer process holds ONLY V3_NEWSROOM_TOKEN.
    const writerClient = new WriterClient({
      siteUrl: 'https://demo.convex.site',
      newsroomToken: 'writer-only-token-1234567890',
      fetchFn: sharedServerFetch,
    })

    // Reviewer process holds ONLY V3_REVIEWER_TOKEN.
    const reviewerClient = new ReviewerClient({
      siteUrl: 'https://demo.convex.site',
      reviewerToken: 'reviewer-only-token-abcdef1234',
      fetchFn: sharedServerFetch,
    })

    const reviewerDaemon = new ReviewerDaemon({
      reviewerId: 'reviewer-proc-1',
      harnessVersion: 'v3.0.0',
      reviewerClient,
      reviewers: [
        createMockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
          verdict: 'approved',
          matterLinkConfirmed: true,
          notes: 'Independently verified archived minutes doc.',
          issues: [],
        })),
      ],
    })

    const { writerModel: _wm, writerProvider: _wp, harnessVersion: _hv, ...draft } =
      baseCandidate
    const bulkRunner = createMockRunner(
      'deepseek',
      'deepseek/deepseek-v4-flash',
      'deepseek',
      () => ({
        needsEscalation: false,
        items: [
          {
            candidate: {
              ...draft,
              priorityScore: 55,
              alertRecommended: false,
              eventKind: 'notice',
              proposedState: 'upcoming',
            },
            confidence: 0.95,
          },
        ],
      }),
    )

    // Run writer ingest in split mode (NO reviewerClient injected!).
    // On the first poll sleep, trigger the independent ReviewerDaemon cycle.
    const ingestResult = await ingestArchivedDocument(
      {
        sourceDocumentId: archivedDoc.sourceDocumentId,
        bodySlug: 'orleans-council',
        jobId: 'job_split_1',
        leaseToken: 'lease_split_1',
      },
      {
        writerClient,
        bulkRunner,
        harnessVersion: 'v3.0.0',
        reviewPollIntervalMs: 1,
        reviewWaitTimeoutMs: 5_000,
        sleepFn: async () => {
          await reviewerDaemon.runOnce()
        },
      },
    )

    expect(ingestResult.disposition).toEqual({
      outcome: 'published',
      submittedCount: 1,
      rejectedCount: 0,
    })
    expect(submittedPayload?.jobId).toBe('job_split_1')
    expect(submittedPayload?.leaseToken).toBe('lease_split_1')

    // Confirm strict credential separation on every endpoint.
    expect(authByEndpoint.get('/api/v3/newsroom/stage-review')).toEqual([
      'Bearer writer-only-token-1234567890',
    ])
    expect(authByEndpoint.get('/api/v3/newsroom/claim-review')).toEqual([
      'Bearer reviewer-only-token-abcdef1234',
    ])
    expect(authByEndpoint.get('/api/v3/newsroom/attest')).toEqual([
      'Bearer reviewer-only-token-abcdef1234',
    ])
    // Reviewer independently fetched the archived evidence doc using V3_REVIEWER_TOKEN!
    expect(authByEndpoint.get('/api/v3/newsroom/doc')).toContain(
      'Bearer reviewer-only-token-abcdef1234',
    )
    expect(authByEndpoint.get('/api/v3/newsroom/submit')).toEqual([
      'Bearer writer-only-token-1234567890',
    ])
  })

  it('enforces distinct provider family, strips writer reasoning, and requires jobId + leaseToken on submit', async () => {
    const authHeadersByPath = new Map<string, string>()
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url
        const path = new URL(url).pathname
        const headers = new Headers(init?.headers)
        authHeadersByPath.set(path, headers.get('authorization') ?? '')

        if (path === '/api/v3/newsroom/attest') {
          return new Response(JSON.stringify({ attestationId: 'att_999' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        if (path === '/api/v3/newsroom/submit') {
          return new Response(
            JSON.stringify({
              accepted: true,
              matterId: 'mat_1',
              eventId: 'evt_1',
              reasons: [],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      },
    )

    const client = new ConvexNewsroomClient({
      siteUrl: 'https://demo.convex.site',
      newsroomToken: 'newsroom-writer-token-1234567890',
      reviewerToken: 'clean-room-reviewer-token-abcdef',
      fetchFn: fetchMock,
    })

    let capturedReviewerPrompt = ''
    const sameFamilyReviewer = createMockRunner(
      'anthropic',
      'claude-sonnet',
      'anthropic',
      () => {
        throw new Error('Same-family reviewer must never be invoked!')
      },
    )
    const crossFamilyReviewer = createMockRunner(
      'meta',
      'meta/muse-ember-1.1',
      'meta',
      (req) => {
        capturedReviewerPrompt = req.userPrompt
        return {
          verdict: 'approved',
          matterLinkConfirmed: true,
          notes: 'Verified exact quote and vote tally.',
          issues: [],
        }
      },
    )

    const candidateWithWriterReasoning = {
      ...baseCandidate,
      writerReasoning: 'SECRET_WRITER_SCRATCHPAD_DO_NOT_LEAK',
      chatHistory: [{ role: 'assistant', content: 'SECRET_CHAT_TRACE' }],
      scratchpad: 'INTERNAL_CHAIN_OF_THOUGHT',
    } as unknown as V3CandidatePayload

    const review = await reviewAndAttestCandidate(
      {
        candidate: candidateWithWriterReasoning,
        archivedEvidenceDocs: [archivedDoc],
      },
      {
        reviewers: [sameFamilyReviewer, crossFamilyReviewer],
        reviewerClient: client,
        harnessVersion: 'v3.0.0',
      },
    )

    expect(review.verdict).toBe('approved')
    expect(review.attestationId).toBe('att_999')
    expect(review.writerProviderFamily).toBe('anthropic')
    expect(review.reviewerProviderFamily).toBe('meta')
    expect(capturedReviewerPrompt).not.toContain(
      'SECRET_WRITER_SCRATCHPAD_DO_NOT_LEAK',
    )
    expect(capturedReviewerPrompt).not.toContain('SECRET_CHAT_TRACE')
    expect(capturedReviewerPrompt).not.toContain('INTERNAL_CHAIN_OF_THOUGHT')
    expect(review.payloadHash).toBe(computePayloadHash(baseCandidate))
    expect(review.evidenceHash).toBe(
      computeEvidenceHash([
        {
          sourceDocumentId: archivedDoc.sourceDocumentId,
          contentHash: archivedDoc.contentHash,
        },
      ]),
    )

    await expect(
      client.submitCandidate({
        candidate: review.sanitizedCandidate,
        jobId: '',
        leaseToken: '',
      }),
    ).rejects.toThrow(/jobId and leaseToken/i)

    const submitRes = await client.submitCandidate({
      candidate: review.sanitizedCandidate,
      jobId: 'job_42',
      leaseToken: 'lease_tok_42',
    })
    expect(submitRes.outcome).toBe('accepted')
    expect(authHeadersByPath.get('/api/v3/newsroom/attest')).toBe(
      'Bearer clean-room-reviewer-token-abcdef',
    )
    expect(authHeadersByPath.get('/api/v3/newsroom/submit')).toBe(
      'Bearer newsroom-writer-token-1234567890',
    )
  })

  it('rejects identical newsroom and reviewer tokens, antigravity provider, and same-family-only reviewers', () => {
    expect(
      () =>
        new ConvexNewsroomClient({
          siteUrl: 'https://demo.convex.site',
          newsroomToken: 'same-token-1234567890',
          reviewerToken: 'same-token-1234567890',
        }),
    ).toThrow(/strictly separate/i)

    expect(() => normalizeProviderFamily('antigravity')).toThrow(
      /not permitted/i,
    )

    const onlyAnthropic = createMockRunner(
      'anthropic',
      'claude-code',
      'anthropic',
      () => ({}),
    )
    expect(() =>
      selectCleanRoomReviewer('claude-code', [onlyAnthropic]),
    ).toThrow(/outside writer provider family "anthropic"/i)
  })

  it('validates V3_CANDIDATE_JSON_SCHEMA and rejects malformed LLM output before review or Convex', async () => {
    expect(V3_CANDIDATE_JSON_SCHEMA.type).toBe('object')
    expect(
      (V3_CANDIDATE_JSON_SCHEMA.properties as Record<string, unknown>)
        .visualBlocks,
    ).toBeDefined()

    expect(validateCandidateShape(baseCandidate).valid).toBe(true)

    const malformed = validateCandidateShape({
      matterKey: '',
      slug: 'bad-slug',
      bodySlug: 'orleans-council',
      jurisdictionSlug: 'orleans-parish',
      category: 'not_a_category',
      title: 'Title',
      plainSummary: 'Summary',
      proposedState: 'made_up_state',
      eventKind: 'adopted',
      eventDay: '05/19/2026', // invalid ISO date
      anchorType: 'ordinance',
      sourceBasis: 'official_record',
      citations: [{ id: '', docKind: 'invalid_kind' }],
      visualBlocks: [
        { kind: 'money_breakdown', title: 'Bad', items: [] },
        { kind: 'unknown_block' },
      ],
      priorityScore: 250,
      priorityRationale: 'reason',
      alertRecommended: 'yes',
      trackerSlugs: [],
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'deepseek',
      harnessVersion: 'v3.0.0',
    })

    expect(malformed.valid).toBe(false)
    if (!malformed.valid) {
      expect(malformed.errors.join('\n')).toContain('matterKey')
      expect(malformed.errors.join('\n')).toContain('category')
      expect(malformed.errors.join('\n')).toContain('eventDay')
      expect(malformed.errors.join('\n')).toContain('priorityScore')
      expect(malformed.errors.join('\n')).toContain('visualBlocks[0].items')
      expect(malformed.errors.join('\n')).toContain('visualBlocks[1].kind')
    }

    // Ensure malformed LLM JSON in ingestArchivedDocument never hits clean-room review or Convex.
    const attestSpy = vi.fn(async () => ({ attestationId: 'should_not_run' }))
    const submitSpy = vi.fn(async () => ({
      outcome: 'accepted' as const,
      reasons: [],
    }))

    const badBulkRunner = createMockRunner(
      'deepseek',
      'deepseek/deepseek-v4-flash',
      'deepseek',
      () => ({
        needsEscalation: false,
        items: [
          {
            confidence: 0.99,
            candidate: {
              matterKey: 'orleans-council:malformed',
              title: 'Broken candidate missing required fields',
            },
          },
        ],
      }),
    )

    const ingestResult = await ingestArchivedDocument(
      {
        sourceDocumentId: archivedDoc.sourceDocumentId,
        document: archivedDoc,
        jobId: 'job_bad_shape',
        leaseToken: 'lease_bad_shape',
      },
      {
        writerClient: {
          getDoc: async () => ({ document: archivedDoc }),
          listMatters: async () => ({ matters: [] }),
          submitCandidate: submitSpy,
        },
        reviewerClient: { attest: attestSpy },
        bulkRunner: badBulkRunner,
        reviewers: [
          createMockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
            verdict: 'approved',
            matterLinkConfirmed: true,
            notes: 'ok',
            issues: [],
          })),
        ],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(attestSpy).not.toHaveBeenCalled()
    expect(submitSpy).not.toHaveBeenCalled()
    expect(ingestResult.disposition.outcome).toBe('rejected')
    expect(ingestResult.disposition.rejectedCount).toBe(1)
    expect(ingestResult.disposition.submittedCount).toBe(0)
  })

  it('deterministically rejects fabricated quotes and raw HTML in visual blocks', async () => {
    const attestSpy = vi.fn(async () => ({ attestationId: 'att_rej' }))
    const reviewer = createMockRunner(
      'meta',
      'meta/muse-ember-1.1',
      'meta',
      () => ({
        verdict: 'approved',
        matterLinkConfirmed: true,
        notes: 'Looks fine.',
        issues: [],
      }),
    )

    const badCandidate: V3CandidatePayload = {
      ...baseCandidate,
      citations: [
        {
          ...baseCandidate.citations[0],
          quote: 'This quote does not exist anywhere in the archived minutes.',
        },
      ],
      visualBlocks: [
        {
          kind: 'money_breakdown',
          title: '<script>alert(1)</script> Paving',
          items: [
            {
              label: 'Road paving',
              amountUsd: 2_500_000,
              amountDisplay: '$2.5M',
              phase: 'budgeted',
              citationId: 'c1',
            },
          ],
        },
      ],
    }

    const res = await reviewAndAttestCandidate(
      { candidate: badCandidate, archivedEvidenceDocs: [archivedDoc] },
      {
        reviewers: [reviewer],
        reviewerClient: { attest: attestSpy },
        harnessVersion: 'v3.0.0',
      },
    )

    expect(res.verdict).toBe('rejected')
    expect(res.issues.some((i) => i.code === 'unverified_quote')).toBe(true)
    expect(res.issues.some((i) => i.code === 'visual_block_invalid')).toBe(true)
    expect(attestSpy).toHaveBeenCalledWith(
      expect.objectContaining({ verdict: 'rejected' }),
    )
  })

  it('sanitizes Frontier CLI subprocess env and escalates high-impact bulk items to Frontier tier', async () => {
    const sanitized = buildSanitizedCliEnv(
      {
        PATH: '/usr/bin',
        HOME: '/home/newsroom',
        V3_NEWSROOM_TOKEN: 'secret-newsroom',
        V3_REVIEWER_TOKEN: 'secret-reviewer',
        CONVEX_DEPLOY_KEY: 'prod:secret',
        OPENROUTER_API_KEY: 'sk-or-v1-secret',
        ANTHROPIC_API_KEY: 'sk-ant-allowed',
      },
      ['ANTHROPIC_API_KEY', 'V3_NEWSROOM_TOKEN'],
    )
    expect(sanitized.PATH).toBe('/usr/bin')
    expect(sanitized.ANTHROPIC_API_KEY).toBe('sk-ant-allowed')
    expect(sanitized.V3_NEWSROOM_TOKEN).toBeUndefined()
    expect(sanitized.V3_REVIEWER_TOKEN).toBeUndefined()
    expect(sanitized.CONVEX_DEPLOY_KEY).toBeUndefined()
    expect(sanitized.OPENROUTER_API_KEY).toBeUndefined()

    const { writerModel: _wm, writerProvider: _wp, harnessVersion: _hv, ...draft } =
      baseCandidate

    const bulkRunner = createMockRunner(
      'google',
      'google/gemini-helium',
      'google',
      () => ({
        needsEscalation: false,
        items: [
          {
            candidate: draft,
            confidence: 0.62,
            needsEscalation: true,
            escalationReason:
              'High dollar amount and complex ordinance language',
          },
        ],
      }),
    )

    let frontierCalled = false
    const frontierRunner = createMockRunner(
      'openai',
      'gpt-6.3-astra',
      'openai',
      () => {
        frontierCalled = true
        return { items: [draft] }
      },
    )

    const reviewer = createMockRunner(
      'meta',
      'meta/muse-ember-1.1',
      'meta',
      () => ({
        verdict: 'approved',
        matterLinkConfirmed: true,
        notes: 'All citations verified.',
        issues: [],
      }),
    )

    const submitSpy = vi.fn(async () => ({
      outcome: 'accepted' as const,
      matterId: 'mat_1',
      eventId: 'evt_1',
      reasons: [],
    }))

    const result = await ingestArchivedDocument(
      {
        sourceDocumentId: archivedDoc.sourceDocumentId,
        document: archivedDoc,
        jobId: 'job_esc_1',
        leaseToken: 'lease_esc_1',
      },
      {
        writerClient: {
          getDoc: async () => ({ document: archivedDoc }),
          listMatters: async () => ({ matters: [] }),
          submitCandidate: submitSpy,
        },
        reviewerClient: {
          attest: async () => ({ attestationId: 'att_ingest_1' }),
        },
        bulkRunner,
        frontierRunner,
        reviewers: [reviewer],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(frontierCalled).toBe(true)
    expect(result.escalatedToFrontier).toBe(true)
    expect(result.processed).toHaveLength(1)
    expect(result.processed[0].writerTier).toBe('frontier')
    expect(result.processed[0].submission?.outcome).toBe('accepted')
    expect(result.disposition.outcome).toBe('published')
    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: 'job_esc_1',
        leaseToken: 'lease_esc_1',
      }),
    )
  })
})
