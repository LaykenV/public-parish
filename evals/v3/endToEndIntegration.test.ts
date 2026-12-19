import agentmailTest from '@agentmail/convex/test'
import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { encryptAddress, hashAddress } from '../../convex/email/secrets'
import schema from '../../convex/schema'
import { modules } from '../../convex/test.setup'
import {
  evaluateCandidate,
  normalizeProviderFamily,
} from '../../convex/v3/gate'
import type { GateSourceDoc } from '../../convex/v3/gate'
import { computeEvidenceHash, computePayloadHash } from '../../convex/v3/hash'
import { chicagoNoonMs, computeNextOutcomeCheckAt } from '../../convex/v3/time'
import type {
  V3AnyDocumentId,
  V3CandidatePayload,
} from '../../convex/v3/validators'

const TODAY = '2026-12-18'
const NOW = Date.parse('2026-12-18T18:00:00Z')
const WORKER_TOKEN = 'v3-e2e-worker-token-secret-9999'
const REVIEWER_TOKEN = 'v3-e2e-reviewer-token-secret-8888'

function setup() {
  return convexTest({ schema, modules, transactionLimits: true })
}

function makeCleanCandidate(
  sourceDocumentId: V3AnyDocumentId,
  contentHash: string,
  overrides: Partial<V3CandidatePayload> = {},
): V3CandidatePayload {
  return {
    matterKey: 'lafayette-parish:ord-e2e-2026-01',
    slug: 'lafayette-e2e-drainage-2026',
    bodySlug: 'lafayette-parish',
    jurisdictionSlug: 'lafayette-parish',
    category: 'contracts_spending',
    title: 'Lafayette Council adopts $1,250,000 drainage contract',
    plainSummary:
      'Council adopted Ordinance PO-099-2026 by a 4-1 vote awarding $1,250,000 for drainage improvements.',
    proposedState: 'outcome_verified',
    eventKind: 'adopted',
    eventDay: '2026-12-17',
    anchorType: 'ordinance',
    anchorValue: 'PO-099-2026',
    sourceBasis: 'official_record',
    citations: [
      {
        id: 'cit-1',
        sourceDocumentId,
        contentHash,
        quote:
          'Ordinance PO-099-2026 was adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil Contractors.',
        locator: 'Page 2',
        url: 'https://www.lafayettela.gov/records/e2e-minutes.pdf',
        docKind: 'minutes',
      },
    ],
    visualBlocks: [
      {
        kind: 'vote_breakdown',
        outcome: 'passed',
        yes: 4,
        no: 1,
        summary: 'Adopted 4-1.',
        citationId: 'cit-1',
      },
    ],
    priorityScore: 85,
    priorityRationale: 'Verified $1,250,000 parish drainage contract adoption.',
    alertRecommended: true,
    trackerSlugs: ['lafayette-drainage'],
    writerModel: 'deepseek/deepseek-v4-flash',
    writerProvider: 'openrouter:deepseek',
    harnessVersion: 'v3.0.0',
    ...overrides,
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('V3_NEWSROOM_TOKEN', WORKER_TOKEN)
  vi.stubEnv('V3_REVIEWER_TOKEN', REVIEWER_TOKEN)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('Checkpoint #2 End-to-End Integration & Security Proofs', () => {
  test('1. Shared provider contract accepts canonical + runner wire names and fails closed on spoofed/unknown names', () => {
    // Runner wire names + matching models succeed
    expect(
      normalizeProviderFamily(
        'openrouter:deepseek',
        'deepseek/deepseek-v4-flash',
      ),
    ).toBe('deepseek')
    expect(
      normalizeProviderFamily('openrouter:meta', 'meta/muse-ember-1.1'),
    ).toBe('meta')
    expect(
      normalizeProviderFamily('openrouter:meta', 'meta-llama/llama-3.3-70b'),
    ).toBe('meta')
    expect(
      normalizeProviderFamily('openrouter:openai', 'openai/gpt-5'),
    ).toBe('openai')
    expect(
      normalizeProviderFamily(
        'openrouter:anthropic',
        'anthropic/claude-sonnet-4',
      ),
    ).toBe('anthropic')
    expect(
      normalizeProviderFamily('openrouter:google', 'google/gemini-2.5-pro'),
    ).toBe('google')
    expect(normalizeProviderFamily('codex-cli', 'gpt-5-codex')).toBe('openai')
    expect(normalizeProviderFamily('claude-code', 'claude-sonnet-4')).toBe(
      'anthropic',
    )
    expect(normalizeProviderFamily('claude', 'claude-opus-4')).toBe('anthropic')
    expect(normalizeProviderFamily('codex', 'codex-mini')).toBe('openai')
    expect(normalizeProviderFamily('gemini', 'gemini-2.5-flash')).toBe('google')
    expect(normalizeProviderFamily('muse', 'muse-ember-1.1')).toBe('meta')

    // Canonical names succeed
    expect(normalizeProviderFamily('anthropic', 'claude-sonnet-4')).toBe(
      'anthropic',
    )
    expect(normalizeProviderFamily('openai', 'gpt-4o')).toBe('openai')
    expect(normalizeProviderFamily('google', 'gemini-2.5-pro')).toBe('google')
    expect(normalizeProviderFamily('meta', 'muse-ember-1.1')).toBe('meta')
    expect(normalizeProviderFamily('deepseek', 'deepseek-r1')).toBe('deepseek')

    // Unrecognized providers fail closed
    expect(normalizeProviderFamily('openrouter:mystery', 'deepseek-r1')).toBe(
      'unknown',
    )
    expect(normalizeProviderFamily('local-ollama', 'deepseek-r1')).toBe(
      'unknown',
    )

    // Cross-family model mismatch fails closed
    expect(
      normalizeProviderFamily(
        'openrouter:deepseek',
        'anthropic/claude-sonnet-4',
      ),
    ).toBe('unknown')
    expect(normalizeProviderFamily('codex-cli', 'claude-sonnet-4')).toBe(
      'unknown',
    )
    expect(normalizeProviderFamily('claude-code', 'openai/gpt-5')).toBe(
      'unknown',
    )
    // Unrecognized model vendor prefix fails closed
    expect(
      normalizeProviderFamily('anthropic', 'evilvendor/claude-sonnet-4'),
    ).toBe('unknown')
  })

  test('2. Full staged reviewer flow over HTTP: stage-review -> claim-review -> attest -> review-status -> lease-fenced submit', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    const minutesText =
      '[[Page 2]]\nOrdinance PO-099-2026 was adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil Contractors.'
    const serverDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/e2e-minutes.pdf',
        title: 'Lafayette Council Minutes Dec 17',
        extractedText: minutesText,
        docKind: 'minutes',
        provenance: 'server_verified',
        now: NOW,
      },
    )

    // Writer claims its ingest job
    const claimJobRes = await t.fetch('/api/v3/newsroom/claim', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ leaseOwner: 'writer-1', limit: 1 }),
    })
    expect(claimJobRes.status).toBe(200)
    const { jobs } = (await claimJobRes.json()) as {
      jobs: Array<{ jobId: string; leaseToken: string }>
    }
    expect(jobs).toHaveLength(1)
    const { jobId, leaseToken } = jobs[0]

    const candidate = makeCleanCandidate(
      serverDoc.sourceDocumentId,
      serverDoc.contentHash,
    )
    const expectedPayloadHash = await computePayloadHash(candidate)
    const expectedEvidenceHash = await computeEvidenceHash(
      candidate.citations.map((c) => ({
        sourceDocumentId: c.sourceDocumentId,
        contentHash: c.contentHash,
      })),
    )

    // Reviewer token CANNOT call stage-review or review-status
    const rogueStage = await t.fetch('/api/v3/newsroom/stage-review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${REVIEWER_TOKEN}` },
      body: JSON.stringify({ candidate, jobId }),
    })
    expect(rogueStage.status).toBe(401)

    // Writer token CANNOT call claim-review
    const rogueClaimReview = await t.fetch('/api/v3/newsroom/claim-review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ claimedBy: 'writer-impersonator' }),
    })
    expect(rogueClaimReview.status).toBe(401)

    // Step A: Writer stages candidate without holding V3_REVIEWER_TOKEN
    const stageRes = await t.fetch('/api/v3/newsroom/stage-review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        candidate,
        payloadHash: expectedPayloadHash,
        evidenceHash: expectedEvidenceHash,
        jobId,
      }),
    })
    expect(stageRes.status).toBe(200)
    const staged = (await stageRes.json()) as {
      reviewId: string
      payloadHash: string
      evidenceHash: string
      status: string
      staged: boolean
    }
    expect(staged.staged).toBe(true)
    expect(staged.status).toBe('pending')
    expect(staged.payloadHash).toBe(expectedPayloadHash)
    expect(staged.evidenceHash).toBe(expectedEvidenceHash)

    // Step B: Writer polls review-status before review -> pending, no verdict, no tokens
    const statusPendingRes = await t.fetch('/api/v3/newsroom/review-status', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        payloadHash: staged.payloadHash,
        evidenceHash: staged.evidenceHash,
      }),
    })
    expect(statusPendingRes.status).toBe(200)
    const statusPending = (await statusPendingRes.json()) as {
      found: boolean
      status: string
      verdict: string | null
    }
    expect(statusPending.found).toBe(true)
    expect(statusPending.status).toBe('pending')
    expect(statusPending.verdict).toBeNull()

    // Step C: Independent reviewer claims review and receives archived evidence directly from Convex
    const claimRevRes = await t.fetch('/api/v3/newsroom/claim-review', {
      method: 'POST',
      headers: { Authorization: `Bearer ${REVIEWER_TOKEN}` },
      body: JSON.stringify({ claimedBy: 'cleanroom-reviewer-1', limit: 5 }),
    })
    expect(claimRevRes.status).toBe(200)
    const { reviews } = (await claimRevRes.json()) as {
      reviews: Array<{
        payloadHash: string
        evidenceHash: string
        candidateJson: string
        evidenceDocs: Array<{
          sourceDocumentId: string
          extractedText: string
          provenance?: string
        }>
      }>
    }
    expect(reviews).toHaveLength(1)
    expect(reviews[0].payloadHash).toBe(expectedPayloadHash)
    expect(reviews[0].evidenceDocs).toHaveLength(1)
    expect(reviews[0].evidenceDocs[0].extractedText).toContain(
      'Ordinance PO-099-2026',
    )
    expect(reviews[0].evidenceDocs[0].provenance).toBe('server_verified')

    // Step D: Independent reviewer attests using runner wire provider (`claude-code`)
    const attestRes = await t.fetch('/api/v3/newsroom/attest', {
      method: 'POST',
      headers: { Authorization: `Bearer ${REVIEWER_TOKEN}` },
      body: JSON.stringify({
        payloadHash: reviews[0].payloadHash,
        evidenceHash: reviews[0].evidenceHash,
        verdict: 'approved',
        reviewerProvider: 'claude-code',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: false,
        notes: 'Independently verified verbatim quote and 4-1 tally.',
        harnessVersion: 'v3.0.0',
      }),
    })
    expect(attestRes.status).toBe(200)

    // Step E: Writer polls review-status -> attested + approved (no secret tokens leaked)
    const statusDoneRes = await t.fetch('/api/v3/newsroom/review-status', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        payloadHash: staged.payloadHash,
        evidenceHash: staged.evidenceHash,
      }),
    })
    expect(statusDoneRes.status).toBe(200)
    const statusDoneText = await statusDoneRes.text()
    expect(statusDoneText).not.toContain(REVIEWER_TOKEN)
    expect(statusDoneText).not.toContain(WORKER_TOKEN)
    const statusDone = JSON.parse(statusDoneText) as {
      status: string
      verdict: string
    }
    expect(statusDone.status).toBe('attested')
    expect(statusDone.verdict).toBe('approved')

    // Step F: Submit without lease fails 400; submit with mismatched body job fails 422; valid lease succeeds 200
    const noLeaseRes = await t.fetch('/api/v3/newsroom/submit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ candidate }),
    })
    expect(noLeaseRes.status).toBe(400)

    // Wrong-body lease fails scope check
    await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'other-body-scope-job',
      jobType: 'ingest_doc',
      bodySlug: 'rapides-parish',
      priority: 99,
      harnessVersion: 'v3.0.0',
      payloadJson: '{}',
      now: NOW,
    })
    const otherClaim = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'writer-1',
      limit: 1,
      now: NOW,
    })
    const wrongScopeRes = await t.fetch('/api/v3/newsroom/submit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        candidate,
        jobId: otherClaim[0].jobId,
        leaseToken: otherClaim[0].leaseToken,
      }),
    })
    expect(wrongScopeRes.status).toBe(422)
    const wrongScopeBody = (await wrongScopeRes.json()) as { reasons: string[] }
    expect(wrongScopeBody.reasons.join(' ')).toMatch(/lease scope mismatch/i)

    // Valid lease submits cleanly
    const submitRes = await t.fetch('/api/v3/newsroom/submit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ candidate, jobId, leaseToken }),
    })
    expect(submitRes.status).toBe(200)
    const submitted = (await submitRes.json()) as { accepted: boolean }
    expect(submitted.accepted).toBe(true)
  })

  test('3. All newly reproduced Astra/Opus attacks are rejected 100% by the Truth Gate', async () => {
    const docId = 'doc-attack-1' as Id<'sourceDocuments'>
    const makeDoc = (
      extractedText: string,
      overrides: Partial<GateSourceDoc['meta']> = {},
    ): Map<string, GateSourceDoc> =>
      new Map([
        [
          docId,
          {
            _id: docId,
            contentHash: 'hash-attack-1',
            extractedText,
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            meta: {
              bodySlug: 'lafayette-parish',
              jurisdictionSlug: 'lafayette-parish',
              docKind: 'minutes',
              provenance: 'server_verified',
              url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
              ...overrides,
            },
          },
        ],
      ])

    const validAttestation = {
      verdict: 'approved' as const,
      reviewerProvider: 'claude-code',
      reviewerModel: 'claude-sonnet-4',
      matterLinkConfirmed: false,
    }

    // Attack A: Inverted 7-2 vote (`outcome: 'failed'` when yes=7 > no=2, and `outcome: 'passed'` when yes=2 <= no=7)
    const voteDocs = makeDoc(
      '[[Page 2]]\nOrdinance PO-099-2026 passed 7-2 on final passage.',
    )
    const invertedFailed = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        title: 'Lafayette Council vote on drainage ordinance',
        plainSummary: 'Council voted 7-2 on Ordinance PO-099-2026.',
        priorityRationale: 'Verified council vote.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote: 'Ordinance PO-099-2026 passed 7-2 on final passage.',
            locator: 'Page 2',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'failed',
            yes: 7,
            no: 2,
            summary: 'Motion failed 7-2.',
            citationId: 'cit-1',
          },
        ],
      }),
      docsById: voteDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(invertedFailed.ok).toBe(false)
    expect(invertedFailed.reasons.join(' ')).toMatch(
      /outcome "failed" contradicts vote tally/i,
    )

    const invertedPassed = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        title: 'Lafayette Council vote on drainage ordinance',
        plainSummary: 'Council voted 2-7 on Ordinance PO-099-2026.',
        priorityRationale: 'Verified council vote.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote: 'Ordinance PO-099-2026 passed 7-2 on final passage.',
            locator: 'Page 2',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 2,
            no: 7,
            summary: 'Motion passed 2-7.',
            citationId: 'cit-1',
          },
        ],
      }),
      docsById: voteDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(invertedPassed.ok).toBe(false)
    expect(invertedPassed.reasons.join(' ')).toMatch(
      /outcome "passed" contradicts vote tally/i,
    )

    // Attack B: Adoption backed ONLY by meeting-opening boilerplate
    const boilerplateDocs = makeDoc(
      '[[Page 1]]\nThe Lafayette City-Parish Council convened at 5:30 PM with a quorum present. Invocation was led by Councilmember Smith.',
    )
    const boilerplateAdoption = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        title: 'Lafayette Council adopts zoning overhaul',
        plainSummary: 'Council adopted the zoning overhaul at its meeting.',
        priorityRationale: 'Major council meeting.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote:
              'The Lafayette City-Parish Council convened at 5:30 PM with a quorum present.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      }),
      docsById: boilerplateDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(boilerplateAdoption.ok).toBe(false)
    expect(boilerplateAdoption.reasons.join(' ')).toMatch(
      /disposition evidence/i,
    )

    // Attack C: Worker-supplied withdrawal notice (trying to bypass via proposedState='withdrawn' + eventKind='notice' or 'withdrawn')
    const workerNoticeDocs = makeDoc(
      '[[Section 1]]\nItem 4 was withdrawn from the December agenda by the sponsor.',
      { docKind: 'notice', provenance: 'worker_supplied' },
    )
    const workerWithdraw = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        title: 'Lafayette Council withdraws Item 4',
        plainSummary: 'Item 4 was withdrawn from the December agenda.',
        proposedState: 'withdrawn',
        eventKind: 'notice',
        priorityRationale: 'Item withdrawn.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote: 'Item 4 was withdrawn from the December agenda by the sponsor.',
            locator: 'Section 1',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'notice',
          },
        ],
        visualBlocks: [],
      }),
      docsById: workerNoticeDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(workerWithdraw.ok).toBe(false)
    expect(workerWithdraw.reasons.join(' ')).toMatch(/worker_supplied/i)

    // Attack D: Cross-marker numeric truncation: "$12" followed by [[Page 2]]\nmillion
    const crossMarkerDocs = makeDoc(
      '[[Page 1]]\nCouncil approved a capital contract of $12\n[[Page 2]]\nmillion for highway resurfacing.',
    )
    const crossMarkerTruncated = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        title: 'Lafayette Council approves $12 contract',
        plainSummary: 'Council approved a capital contract of $12.',
        priorityRationale: 'Capital contract approval.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote: 'Council approved a capital contract of $12',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      }),
      docsById: crossMarkerDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(crossMarkerTruncated.ok).toBe(false)
    expect(crossMarkerTruncated.reasons.join(' ')).toMatch(
      /truncated right before a monetary scale word/i,
    )

    // Attack E: Cross-parish jurisdiction mismatch (Orleans doc claiming Lafayette parish; and statewide doc NOT naming Lafayette)
    const orleansDocs = makeDoc(
      '[[Page 2]]\nOrdinance PO-099-2026 was adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil Contractors.',
      { jurisdictionSlug: 'orleans-parish' },
    )
    const crossParish = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        jurisdictionSlug: 'lafayette-parish',
      }),
      docsById: orleansDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(crossParish.ok).toBe(false)
    expect(crossParish.reasons.join(' ')).toMatch(/jurisdiction mismatch/i)

    const statewideNoNameDocs = makeDoc(
      '[[Page 2]]\nThe Commission approved a statewide utility rider by a 4-1 vote.',
      { bodySlug: 'lpsc', jurisdictionSlug: 'louisiana' },
    )
    const statewideMismatch = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        bodySlug: 'lpsc',
        jurisdictionSlug: 'lafayette-parish',
        title: 'LPSC approves utility rider',
        plainSummary: 'Commission approved a utility rider by a 4-1 vote.',
        priorityRationale: 'Utility order.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote:
              'The Commission approved a statewide utility rider by a 4-1 vote.',
            locator: 'Page 2',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      }),
      docsById: statewideNoNameDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(statewideMismatch.ok).toBe(false)
    expect(statewideMismatch.reasons.join(' ')).toMatch(
      /does not explicitly name target parish/i,
    )

    // Statewide doc that DOES explicitly name Lafayette Parish is ALLOWED!
    const statewideNamedDocs = makeDoc(
      '[[Page 2]]\nThe Commission approved the Lafayette Parish utility rate order by a 4-1 vote.',
      { bodySlug: 'lpsc', jurisdictionSlug: 'louisiana' },
    )
    const statewideValid = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        bodySlug: 'lpsc',
        jurisdictionSlug: 'lafayette-parish',
        title: 'LPSC approves Lafayette Parish utility order',
        plainSummary:
          'The Commission approved the Lafayette Parish utility rate order 4-1.',
        priorityRationale: 'Utility rate order for Lafayette Parish.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote:
              'The Commission approved the Lafayette Parish utility rate order by a 4-1 vote.',
            locator: 'Page 2',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      }),
      docsById: statewideNamedDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(statewideValid.ok).toBe(true)

    // Attack F: Mismatched video timestamp vs [[Section 00:14:22]] (862s vs 120s)
    const videoDocs = makeDoc(
      '[[Section 00:14:22]]\nCouncil voted 4-1 to approve the rezoning request.',
      { docKind: 'video_transcript', provenance: 'worker_supplied' },
    )
    const mismatchedTs = evaluateCandidate({
      candidate: makeCleanCandidate(docId, 'hash-attack-1', {
        title: 'Lafayette Council votes 4-1 on rezoning request',
        plainSummary: 'Council voted 4-1 to approve the rezoning request.',
        sourceBasis: 'meeting_video',
        eventKind: 'voted',
        priorityRationale: 'Council rezoning vote.',
        citations: [
          {
            id: 'cit-1',
            sourceDocumentId: docId,
            contentHash: 'hash-attack-1',
            quote: 'Council voted 4-1 to approve the rezoning request.',
            locator: 'Section 00:14:22',
            url: 'https://www.lafayettela.gov/records/attack-doc.pdf',
            docKind: 'video_transcript',
            timestampSec: 120,
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 4,
            no: 1,
            summary: 'Passed 4-1.',
            citationId: 'cit-1',
          },
        ],
      }),
      docsById: videoDocs,
      existingMatter: null,
      attestation: validAttestation,
      today: TODAY,
    })
    expect(mismatchedTs.ok).toBe(false)
    expect(mismatchedTs.reasons.join(' ')).toMatch(
      /timestampSec \(120\) disagrees with matched video segment locator/i,
    )
  })

  test('4. Worker archive isolation keeps V2 sourceDocuments untouched, per-body allowedVideoHosts drops wildcard, and {year} resolves in Chicago time', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {
      now: Date.parse('2026-12-18T18:00:00Z'),
    })

    // Verify {year} resolved in Rapides outcomeSources & adapterKinds populated
    const bodies = await t.query(api.v3.public.listBodies, { limit: 100 })
    const rapides = bodies.find((b) => b.slug === 'rapides-parish')
    expect(rapides).toBeDefined()
    expect(
      rapides!.outcomeSources.some((s) =>
        s.url.includes('2026-police-jury-meetings'),
      ),
    ).toBe(true)
    expect(
      rapides!.outcomeSources.some((s) => s.url.includes('{year}')),
    ).toBe(false)
    expect(rapides!.adapterKinds).toContain('html')

    // Per-body allowedVideoHosts: LLA has NO allowedVideoHosts -> youtube.com MUST be rejected even for video_transcript!
    await expect(
      t.mutation(internal.v3.watchers.archiveDiscoveredDocument, {
        bodySlug: 'lla',
        url: 'https://www.youtube.com/watch?v=rogue123',
        title: 'Rogue YouTube for LLA',
        extractedText: '[[Section 00:01:00]]\nAudit summary.',
        docKind: 'video_transcript',
        provenance: 'worker_supplied',
        now: NOW,
      }),
    ).rejects.toThrow(/allowed https host/i)

    // Worker archive via HTTP /api/v3/newsroom/archive-doc MUST write to v3WorkerDocuments, NOT V2 sourceDocuments!
    const workerRes = await t.fetch('/api/v3/newsroom/archive-doc', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/worker-upload-agenda.pdf',
        title: 'Worker Uploaded Agenda',
        extractedText: '[[Page 1]]\nItem 1: Drainage study notice.',
        docKind: 'agenda',
      }),
    })
    expect(workerRes.status).toBe(200)
    const workerArchived = (await workerRes.json()) as {
      sourceDocumentId: string
      status: string
    }
    expect(workerArchived.status).toBe('new')

    // Confirm V2 sourceDocuments has ZERO rows, while v3WorkerDocuments has 1 row!
    const counts = await t.run(async (ctx) => ({
      v2SourceDocs: (await ctx.db.query('sourceDocuments').collect()).length,
      v3WorkerDocs: (await ctx.db.query('v3WorkerDocuments').collect()).length,
      v3DocMetas: await ctx.db.query('v3DocumentMeta').collect(),
    }))
    expect(counts.v2SourceDocs).toBe(0)
    expect(counts.v3WorkerDocs).toBe(1)
    expect(counts.v3DocMetas).toHaveLength(1)
    expect(counts.v3DocMetas[0].workerDocumentId).toBe(
      workerArchived.sourceDocumentId,
    )
    expect(counts.v3DocMetas[0].sourceDocumentId).toBeUndefined()
    expect(counts.v3DocMetas[0].provenance).toBe('worker_supplied')

    // Verify backfillV2DocumentMeta creates server_verified meta for pre-existing V2 sourceDocuments
    const v2DocId = await t.run(async (ctx) => {
      const sourceId = await ctx.db.insert('sources', {
        slug: 'lafayette-parish',
        name: 'Lafayette City-Parish Council',
        jurisdictionSlug: 'lafayette-parish',
        category: 'parish',
        rootUrl: 'https://www.lafayettela.gov',
        allowedHosts: ['www.lafayettela.gov'],
        adapterType: 'html',
        cadenceHours: 24,
        status: 'active',
      })
      return await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: 'https://www.lafayettela.gov/records/v2-legacy-minutes.pdf',
        title: 'Council Regular Meeting Minutes Dec 2026',
        contentHash: 'legacy-v2-hash-1',
        extractedText: '[[Page 1]]\nLegacy minutes text.',
        extractedTextTruncated: false,
        fetchedAt: NOW - 10_000,
        status: 'extracted',
      })
    })
    const backfill = await t.mutation(
      internal.v3.watchers.backfillV2DocumentMeta,
      { batchSize: 10 },
    )
    expect(backfill.created).toBe(1)
    expect(backfill.isDone).toBe(true)

    const backfilledMeta = await t.run(async (ctx) =>
      ctx.db
        .query('v3DocumentMeta')
        .withIndex('by_sourceDocumentId', (q) =>
          q.eq('sourceDocumentId', v2DocId),
        )
        .unique(),
    )
    expect(backfilledMeta?.provenance).toBe('server_verified')
    expect(backfilledMeta?.docKind).toBe('minutes')
    expect(backfilledMeta?.bodySlug).toBe('lafayette-parish')
  })

  test('5. Grouped hunt_outcome union-merges matterKeys across batches, Chicago noon handles CST/CDT, and multi-topic listFeed avoids truncation', async () => {
    const t = setup()

    // Chicago noon check: CST (Dec 18 -> 18:00 UTC) and CDT (Jul 15 -> 17:00 UTC)
    expect(new Date(chicagoNoonMs('2026-12-18')).toISOString()).toBe(
      '2026-12-18T18:00:00.000Z',
    )
    expect(new Date(chicagoNoonMs('2026-07-15')).toISOString()).toBe(
      '2026-07-15T17:00:00.000Z',
    )
    const nextCheckWinter = computeNextOutcomeCheckAt(
      '2026-12-18',
      Date.parse('2026-12-18T15:00:00Z'), // 9 AM CST -> Day 0 noon CST (18:00 UTC)
    )
    expect(new Date(nextCheckWinter).toISOString()).toBe(
      '2026-12-18T18:00:00.000Z',
    )

    // Grouped hunt union-merge across two batches with same dedupeKey
    const dedupeKey = 'hunt:lafayette-parish:2026-12-15:2026-12-18'
    const batch1 = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey,
      jobType: 'hunt_outcome',
      bodySlug: 'lafayette-parish',
      meetingDay: '2026-12-15',
      matterKey: 'lafayette-parish:m1',
      priority: 50,
      harnessVersion: 'v3.0.0',
      payloadJson: JSON.stringify({
        matterKey: 'lafayette-parish:m1',
        matterKeys: ['lafayette-parish:m1', 'lafayette-parish:m2'],
        triggers: ['upcoming_overdue'],
        pastGrace: false,
        pastGraceMatterKeys: [],
      }),
      now: NOW,
    })
    expect(batch1.enqueued).toBe(true)

    const batch2 = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey,
      jobType: 'hunt_outcome',
      bodySlug: 'lafayette-parish',
      meetingDay: '2026-12-15',
      matterKey: 'lafayette-parish:m3',
      priority: 72,
      harnessVersion: 'v3.0.0',
      payloadJson: JSON.stringify({
        matterKey: 'lafayette-parish:m3',
        matterKeys: ['lafayette-parish:m2', 'lafayette-parish:m3'],
        triggers: ['awaiting_recheck'],
        pastGrace: true,
        pastGraceMatterKeys: ['lafayette-parish:m3'],
      }),
      now: NOW + 1_000,
    })
    expect(batch2.deduped).toBe(true)
    expect(batch2.jobId).toBe(batch1.jobId)

    const mergedJob = await t.run(async (ctx) =>
      ctx.db.get('v3WorkQueue', batch1.jobId),
    )
    expect(mergedJob?.priority).toBe(92)
    const parsedMerged = JSON.parse(mergedJob!.payloadJson) as {
      matterKeys: string[]
      pastGrace: boolean
      pastGraceMatterKeys: string[]
      triggers: string[]
    }
    expect(parsedMerged.matterKeys).toEqual([
      'lafayette-parish:m1',
      'lafayette-parish:m2',
      'lafayette-parish:m3',
    ])
    expect(parsedMerged.pastGrace).toBe(true)
    expect(parsedMerged.pastGraceMatterKeys).toEqual(['lafayette-parish:m3'])
    expect(parsedMerged.triggers).toEqual([
      'upcoming_overdue',
      'awaiting_recheck',
    ])

    // Multi-topic listFeed queries per category via compound index before .take()
    await t.run(async (ctx) => {
      // Seed 65 high-priority 'other' matters so a naive non-indexed .take(60) would starve utilities & taxes_fees
      for (let i = 0; i < 65; i += 1) {
        await ctx.db.insert('v3Matters', {
          matterKey: `lafayette-parish:other-${i}`,
          slug: `lafayette-other-${i}`,
          bodySlug: 'lafayette-parish',
          jurisdictionSlug: 'lafayette-parish',
          category: 'other',
          title: `Other Matter ${i}`,
          plainSummary: 'Routine item.',
          state: 'outcome_verified',
          anchorType: 'none',
          latestEventDay: '2026-12-17',
          sourceBasis: 'official_record',
          priorityScore: 95,
          priorityRationale: 'High priority filler.',
          alertEligible: false,
          checkedSources: [],
          lastCheckedAt: NOW,
          trackerSlugs: [],
          legacyReceiptSlugs: [],
          harnessVersion: 'v3.0.0',
          updatedAt: NOW,
          searchText: `Other Matter ${i}`,
        })
      }
      await ctx.db.insert('v3Matters', {
        matterKey: 'lafayette-parish:util-1',
        slug: 'lafayette-utility-rate',
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        category: 'utilities',
        title: 'Utility Rate Decision',
        plainSummary: 'Sewer rate adjusted.',
        state: 'outcome_verified',
        anchorType: 'none',
        latestEventDay: '2026-12-16',
        sourceBasis: 'official_record',
        priorityScore: 72,
        priorityRationale: 'Utility rate.',
        alertEligible: false,
        checkedSources: [],
        lastCheckedAt: NOW,
        trackerSlugs: [],
        legacyReceiptSlugs: [],
        harnessVersion: 'v3.0.0',
        updatedAt: NOW,
        searchText: 'Utility Rate Decision',
      })
      await ctx.db.insert('v3Matters', {
        matterKey: 'lafayette-parish:tax-1',
        slug: 'lafayette-millage-vote',
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        category: 'taxes_fees',
        title: 'Millage Vote Decision',
        plainSummary: 'Millage renewed.',
        state: 'outcome_verified',
        anchorType: 'none',
        latestEventDay: '2026-12-16',
        sourceBasis: 'official_record',
        priorityScore: 68,
        priorityRationale: 'Tax millage.',
        alertEligible: false,
        checkedSources: [],
        lastCheckedAt: NOW,
        trackerSlugs: [],
        legacyReceiptSlugs: [],
        harnessVersion: 'v3.0.0',
        updatedAt: NOW,
        searchText: 'Millage Vote Decision',
      })
    })

    const multiFeed = await t.query(api.v3.public.listFeed, {
      today: TODAY,
      jurisdictionSlug: 'lafayette-parish',
      categories: ['utilities', 'taxes_fees'],
      limit: 20,
    })
    expect(multiFeed.map((m) => m.slug)).toEqual([
      'lafayette-utility-rate',
      'lafayette-millage-vote',
    ])
  })

  test('6. Alert cutover: paused -> v3_live -> idempotent rerun -> rollback, and legacy V2 alert guard skips during v3', async () => {
    const hmacKey = btoa(String.fromCharCode(...new Uint8Array(32)))
    const aesKey = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)))
    const testSite = 'https://test-deployment.convex.site'
    vi.stubEnv('EMAIL_ADDRESS_HMAC_KEY', hmacKey)
    vi.stubEnv('EMAIL_ENCRYPTION_KEY', aesKey)
    vi.stubEnv('AGENTMAIL_API_KEY', 'test-agentmail-key')
    vi.stubEnv('AGENTMAIL_UPDATES_INBOX_ID', 'updates@example.com')
    vi.stubEnv('CONVEX_SITE_URL', testSite)

    const sent: Array<{ to: unknown; subject: string; text: string; html: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
        sent.push(
          JSON.parse(String(init?.body)) as {
            to: unknown
            subject: string
            text: string
            html: string
          },
        )
        return Response.json({
          message_id: `e2e-msg-${sent.length}`,
          thread_id: `e2e-thread-${sent.length}`,
        })
      }),
    )

    const t = setup()
    agentmailTest.register(t)

    const verifiedAddr = 'verified-resident@example.com'
    const unsubAddr = 'unsub-resident@example.com'
    const [verifiedEnc, verifiedHash, unsubEnc, unsubHash] = await Promise.all([
      encryptAddress(verifiedAddr),
      hashAddress(verifiedAddr),
      encryptAddress(unsubAddr),
      hashAddress(unsubAddr),
    ])

    // Seed verified subscriber + unsubscribed subscriber + follows + eligible V3 matter
    await t.run(async (ctx) => {
      const verifiedSub = await ctx.db.insert('emailSubscribers', {
        addressHash: verifiedHash,
        encryptedAddress: verifiedEnc,
        encryptionVersion: 1,
        state: 'verified',
        verifiedAt: NOW - 86_400_000,
        createdAt: NOW - 86_400_000,
        updatedAt: NOW - 86_400_000,
      })
      const unsubSub = await ctx.db.insert('emailSubscribers', {
        addressHash: unsubHash,
        encryptedAddress: unsubEnc,
        encryptionVersion: 1,
        state: 'unsubscribed',
        unsubscribedAt: NOW - 10_000,
        createdAt: NOW - 86_400_000,
        updatedAt: NOW - 10_000,
      })
      await ctx.db.insert('follows', {
        subscriberId: verifiedSub,
        targetType: 'jurisdiction',
        targetKey: 'lafayette-parish',
        cadence: 'instant',
        createdAt: NOW - 86_400_000,
        updatedAt: NOW - 86_400_000,
      })
      await ctx.db.insert('follows', {
        subscriberId: unsubSub,
        targetType: 'jurisdiction',
        targetKey: 'lafayette-parish',
        cadence: 'instant',
        createdAt: NOW - 86_400_000,
        updatedAt: NOW - 86_400_000,
      })
      const alertMatterId = await ctx.db.insert('v3Matters', {
        matterKey: 'lafayette-parish:alert-hearing-1',
        slug: 'lafayette-alert-hearing-1',
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        category: 'contracts_spending',
        title: 'Upcoming Drainage Hearing',
        plainSummary: 'Hearing set in 2 days.',
        state: 'upcoming',
        anchorType: 'docket',
        anchorValue: 'D-2026-1',
        scheduledDay: '2026-12-20',
        latestEventDay: '2026-12-18',
        sourceBasis: 'official_record',
        priorityScore: 88,
        priorityRationale: 'Imminent hearing.',
        alertEligible: true,
        checkedSources: [],
        lastCheckedAt: NOW,
        trackerSlugs: ['lafayette-drainage'],
        legacyReceiptSlugs: [],
        harnessVersion: 'v3.0.0',
        updatedAt: NOW,
        searchText: 'Upcoming Drainage Hearing',
      })
      const alertDocId = await ctx.db.insert('v3WorkerDocuments', {
        bodySlug: 'lafayette-parish',
        jurisdictionSlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/alert-hearing-1.pdf',
        title: 'Upcoming Drainage Hearing Agenda',
        contentHash: 'hash-alert-hearing-1',
        extractedText: '[[Page 1]]\nUpcoming Drainage Hearing set for Dec 20.',
        docKind: 'agenda',
        archivedAt: NOW,
      })
      const alertAttId = await ctx.db.insert('v3ReviewAttestations', {
        payloadHash: 'payload-alert-hearing-1',
        evidenceHash: 'evidence-alert-hearing-1',
        verdict: 'approved',
        reviewerProvider: 'anthropic',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: false,
        notes: 'Verified hearing notice.',
        harnessVersion: 'v3.0.0',
        createdAt: NOW,
      })
      const alertEventId = await ctx.db.insert('v3MatterEvents', {
        matterId: alertMatterId,
        matterKey: 'lafayette-parish:alert-hearing-1',
        eventKind: 'hearing_scheduled',
        eventDay: '2026-12-18',
        headline: 'Upcoming Drainage Hearing',
        plainSummary: 'Hearing set in 2 days.',
        evidenceDocIds: [alertDocId],
        citations: [
          {
            id: 'cit-alert-1',
            sourceDocumentId: alertDocId,
            contentHash: 'hash-alert-hearing-1',
            quote: 'Upcoming Drainage Hearing set for Dec 20.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/alert-hearing-1.pdf',
            docKind: 'agenda',
          },
        ],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'openrouter:deepseek',
        reviewerModel: 'claude-sonnet-4',
        reviewerProvider: 'anthropic',
        payloadHash: 'payload-alert-hearing-1',
        evidenceHash: 'evidence-alert-hearing-1',
        reviewAttestationId: alertAttId,
        harnessVersion: 'v3.0.0',
        publishedAt: NOW,
      })
      await ctx.db.patch('v3Matters', alertMatterId, {
        latestEventId: alertEventId,
      })
    })

    // Stage 1: Default/paused -> immediately skips with queued: 0, skippedReason: 'paused'
    const pausedRes = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(pausedRes).toMatchObject({ queued: 0, skippedReason: 'paused' })

    // Stage 2: Flip readerMode='v3', alertsMode='paused' -> V3 alerts still paused AND legacy V2 alerts blocked!
    await t.mutation(internal.v3.public.setCutoverConfigInternal, {
      readerMode: 'v3',
      alertsMode: 'paused',
    })
    expect(await t.query(internal.v3.alerts.isV3ReaderActive, {})).toBe(true)
    const legacyAdvanceDuringV3 = await t.mutation(
      internal.email.released.advance,
      { timing: 'instant' },
    )
    expect(legacyAdvanceDuringV3.state).toBe('off')

    const stillPausedRes = await t.action(
      internal.v3.alerts.dispatchV3Alerts,
      { now: NOW, today: TODAY, cadence: 'instant' },
    )
    expect(stillPausedRes).toMatchObject({ queued: 0, skippedReason: 'paused' })
    expect(sent).toHaveLength(0)

    // Stage 3: Flip alertsMode='v3_live' -> queues to AgentMail for verified subscriber only
    await t.mutation(internal.v3.public.setCutoverConfigInternal, {
      readerMode: 'v3',
      alertsMode: 'v3_live',
    })
    const liveFirst = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW,
      today: TODAY,
      cadence: 'instant',
    })
    expect(liveFirst.queued).toBe(1)
    expect(liveFirst.failed).toBe(0)
    expect(liveFirst.skippedReason).toBeUndefined()

    const deliveries = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').collect(),
    )
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0].status).toBe('queued')
    expect(deliveries[0].outboundId).toBeTruthy()
    expect(deliveries[0].unsubscribeTokenHash).toBeTruthy()

    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(sent).toHaveLength(1)
    expect(sent[0].to).toBe(verifiedAddr)
    expect(sent[0].text).toContain(`${testSite}/matter/lafayette-alert-hearing-1`)

    // Reconcile transitions queued -> sent after AgentMail finishes delivery
    const reconciled = await t.mutation(
      internal.v3.alerts.reconcileV3Deliveries,
      { now: NOW + 65_000 },
    )
    expect(reconciled).toEqual({ checked: 1, updated: 1 })
    const deliveryAfterReconcile = await t.run((ctx) =>
      ctx.db.query('emailDeliveries').unique(),
    )
    expect(deliveryAfterReconcile?.status).toBe('sent')

    // Stage 4: Idempotent rerun MUST NOT double-send!
    const liveSecond = await t.action(internal.v3.alerts.dispatchV3Alerts, {
      now: NOW + 70_000,
      today: TODAY,
      cadence: 'instant',
    })
    expect(liveSecond.queued).toBe(0)
    expect(sent).toHaveLength(1)

    // Stage 5: Rollback to readerMode='v2', alertsMode='paused'
    await t.mutation(internal.v3.public.setCutoverConfigInternal, {
      readerMode: 'v2',
      alertsMode: 'paused',
    })
    expect(await t.query(internal.v3.alerts.isV3ReaderActive, {})).toBe(false)
    const afterRollback = await t.action(
      internal.v3.alerts.dispatchV3Alerts,
      { now: NOW + 120_000, today: TODAY, cadence: 'instant' },
    )
    expect(afterRollback).toMatchObject({ queued: 0, skippedReason: 'paused' })
  })

  test('7. Server-side fetchOfficialUrl validates allowedHosts, computes real raw-byte SHA-256, and writes server_verified sourceDocuments', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    const sampleHtml =
      '<!doctype html><html><head><title>Dec 17 Minutes</title></head><body><p>Ordinance PO-111-2026 passed 5-0 awarding $500,000.</p><script>alert(1)</script></body></html>'
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(sampleHtml, {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
      ),
    )

    // Disallowed host rejected with 400
    const badRes = await t.fetch('/api/v3/newsroom/fetch-official-url', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        bodySlug: 'lafayette-parish',
        url: 'https://evil.example.com/fake-minutes.html',
        docKind: 'minutes',
      }),
    })
    expect(badRes.status).toBe(400)

    // Allowlisted official host succeeds and writes server_verified sourceDocuments + v3DocumentMeta
    const okRes = await t.fetch('/api/v3/newsroom/fetch-official-url', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/minutes/2026-12-17.html',
        docKind: 'minutes',
      }),
    })
    expect(okRes.status).toBe(200)
    const fetched = (await okRes.json()) as {
      sourceDocumentId: string
      contentHash: string
      provenance: string
      isPdf: boolean
      status: string
    }
    expect(fetched.provenance).toBe('server_verified')
    expect(fetched.isPdf).toBe(false)
    expect(fetched.status).toBe('new')
    expect(fetched.contentHash).toMatch(/^[a-f0-9]{64}$/)

    const stored = await t.run(async (ctx) => ({
      v2SourceDocs: await ctx.db.query('sourceDocuments').collect(),
      v3WorkerDocs: await ctx.db.query('v3WorkerDocuments').collect(),
      metas: await ctx.db.query('v3DocumentMeta').collect(),
    }))
    expect(stored.v2SourceDocs).toHaveLength(1)
    expect(stored.v3WorkerDocs).toHaveLength(0)
    expect(stored.v2SourceDocs[0].extractedText).toContain('[[Section 1]]')
    expect(stored.v2SourceDocs[0].extractedText).toContain(
      'Ordinance PO-111-2026 passed 5-0 awarding $500,000.',
    )
    expect(stored.v2SourceDocs[0].extractedText).not.toContain('alert(1)')
    expect(stored.metas).toHaveLength(1)
    expect(stored.metas[0].provenance).toBe('server_verified')
    expect(stored.metas[0].sourceDocumentId).toBe(fetched.sourceDocumentId)
  })
})
