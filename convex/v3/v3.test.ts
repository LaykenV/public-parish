import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import {
  evaluateCandidate,
  isValidMatterTransition,
  normalizeProviderFamily,
} from './gate'
import {
  canonicalizeJson,
  computeEvidenceHash,
  computePayloadHash,
  sha256Hex,
} from './hash'
import { chicagoTodayFromMs } from './time'
import type { V3AnyDocumentId, V3CandidatePayload } from './validators'

const NOW = Date.parse('2026-12-18T14:00:00Z')
const TODAY = '2026-12-18'
const WORKER_TOKEN = 'v3-worker-secret-token-1234567890'
const REVIEWER_TOKEN = 'v3-reviewer-secret-token-0987654321'

function setup() {
  return convexTest({ schema, modules, transactionLimits: true })
}
type Harness = ReturnType<typeof setup>

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  vi.stubEnv('V3_NEWSROOM_TOKEN', WORKER_TOKEN)
  vi.stubEnv('V3_REVIEWER_TOKEN', REVIEWER_TOKEN)
  vi.stubEnv('ADMIN_EMAIL', 'owner@publicparish.invalid')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function seedSourceDoc(
  t: Harness,
  params: {
    bodySlug?: string
    url?: string
    title?: string
    extractedText: string
    docKind?:
      | 'agenda'
      | 'minutes'
      | 'ordinance'
      | 'resolution'
      | 'contract'
      | 'payment'
      | 'audit'
      | 'order'
      | 'notice'
      | 'video_transcript'
      | 'other'
    meetingDay?: string
  },
) {
  const bodySlug = params.bodySlug ?? 'lafayette-parish'
  await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})
  return await t.mutation(internal.v3.watchers.archiveDiscoveredDocument, {
    bodySlug,
    url: params.url ?? 'https://www.lafayettela.gov/records/doc-1.pdf',
    title: params.title ?? 'Official Meeting Record',
    extractedText: params.extractedText,
    docKind: params.docKind ?? 'minutes',
    ...(params.meetingDay === undefined
      ? {}
      : { meetingDay: params.meetingDay }),
    now: NOW,
  })
}

async function attestCandidate(
  t: Harness,
  candidate: V3CandidatePayload,
  overrides?: {
    verdict?: 'approved' | 'rejected'
    reviewerProvider?: string
    reviewerModel?: string
    matterLinkConfirmed?: boolean
    notes?: string
  },
) {
  const payloadHash = await computePayloadHash(candidate)
  const evidenceHash = await computeEvidenceHash(
    candidate.citations.map((c) => ({
      sourceDocumentId: c.sourceDocumentId,
      contentHash: c.contentHash,
    })),
  )
  const res = await t.mutation(internal.v3.gate.recordReviewAttestation, {
    payloadHash,
    evidenceHash,
    verdict: overrides?.verdict ?? 'approved',
    reviewerProvider: overrides?.reviewerProvider ?? 'anthropic',
    reviewerModel: overrides?.reviewerModel ?? 'claude-sonnet-4',
    matterLinkConfirmed: overrides?.matterLinkConfirmed ?? false,
    notes: overrides?.notes ?? 'Verified against archived text.',
    harnessVersion: candidate.harnessVersion,
  })
  return { payloadHash, evidenceHash, attestationId: res.attestationId }
}

function makeBaseCandidate(
  docId: V3AnyDocumentId,
  contentHash: string,
  overrides: Partial<V3CandidatePayload> = {},
): V3CandidatePayload {
  return {
    matterKey: 'lafayette-parish:ord-2026-42',
    slug: 'lafayette-drainage-contract-ord-2026-42',
    bodySlug: 'lafayette-parish',
    jurisdictionSlug: 'lafayette-parish',
    category: 'contracts_spending',
    title: 'Lafayette Council approves $1,250,000 drainage contract',
    plainSummary:
      'The council adopted Ordinance PO-042-2026 awarding $1,250,000 for Vermilion River drainage improvements, raising the monthly drainage fee from $12.50 to $18.75.',
    proposedState: 'outcome_verified',
    eventKind: 'adopted',
    eventDay: '2026-12-17',
    anchorType: 'ordinance',
    anchorValue: 'PO-042-2026',
    sourceBasis: 'official_record',
    citations: [
      {
        id: 'cit-1',
        sourceDocumentId: docId,
        contentHash,
        quote:
          'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
        locator: 'Page 1',
        url: 'https://www.lafayettela.gov/records/doc-1.pdf',
        docKind: 'minutes',
      },
      {
        id: 'cit-2',
        sourceDocumentId: docId,
        contentHash,
        quote:
          'The monthly drainage fee increases from $12.50 to $18.75 effective January 1, 2027 across Lafayette Parish.',
        locator: 'Page 2',
        url: 'https://www.lafayettela.gov/records/doc-1.pdf',
        docKind: 'minutes',
      },
    ],
    visualBlocks: [
      {
        kind: 'money_breakdown',
        title: 'Contract award',
        items: [
          {
            label: 'Bayou Civil LLC drainage repairs',
            amountUsd: 1250000,
            amountDisplay: '$1,250,000',
            phase: 'awarded',
            citationId: 'cit-1',
          },
        ],
      },
      {
        kind: 'before_after',
        title: 'Monthly drainage fee',
        metricLabel: 'Residential fee',
        beforeDisplay: '$12.50',
        beforeValue: 12.5,
        afterDisplay: '$18.75',
        afterValue: 18.75,
        deltaDisplay: '+$6.25/mo',
        unit: 'USD/month',
        citationId: 'cit-2',
      },
      {
        kind: 'vote_breakdown',
        outcome: 'passed',
        yes: 4,
        no: 1,
        abstain: 0,
        absent: 0,
        summary: 'Adopted 4-1 by the Lafayette Parish Council.',
        rollCall: [
          { member: 'Council Member A', vote: 'yes' },
          { member: 'Council Member B', vote: 'no' },
        ],
        citationId: 'cit-1',
      },
      {
        kind: 'decision_timeline',
        steps: [
          {
            date: '2026-12-17',
            label: 'Ordinance adopted 4-1',
            status: 'completed',
            citationId: 'cit-1',
          },
          {
            date: '2027-01-01',
            label: 'New fee rate takes effect',
            status: 'upcoming',
            citationId: 'cit-2',
          },
        ],
      },
      {
        kind: 'action_window',
        actionLabel: 'Public comment on implementation rules',
        deadlineDay: '2026-12-22',
        timeDisplay: '5:30 PM',
        location: 'Lafayette City-Parish Hall',
        howToParticipate: 'Sign up at the clerk desk before the meeting.',
        citationId: 'cit-2',
      },
      {
        kind: 'impact_map',
        title: 'Affected areas',
        areas: [
          {
            label: 'Lafayette Parish',
            jurisdictionSlug: 'lafayette-parish',
            detail: 'All residential drainage accounts.',
          },
        ],
        citationId: 'cit-2',
      },
    ],
    priorityScore: 86,
    priorityRationale: 'Exceeds $1,250,000 contract and changes household fees.',
    alertRecommended: true,
    trackerSlugs: ['lafayette-drainage'],
    legacyReceiptSlugs: ['old-v2-lafayette-drainage-slug'],
    writerModel: 'google/gemini-4-neon',
    writerProvider: 'google',
    harnessVersion: 'v3.0.0',
    ...overrides,
  }
}

const SAMPLE_MINUTES_TEXT = [
  '[[Page 1]]',
  'Lafayette Parish Council Minutes - December 17, 2026.',
  'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
  '[[Page 2]]',
  'The monthly drainage fee increases from $12.50 to $18.75 effective January 1, 2027 across Lafayette Parish.',
].join('\n')

describe('canonical hashing & tamper detection', () => {
  test('canonicalizeJson is key-order independent and drops undefined fields', () => {
    const a = canonicalizeJson({ b: 2, a: 1, c: undefined, nested: { z: true, y: false } })
    const b = canonicalizeJson({ nested: { y: false, z: true }, a: 1, b: 2 })
    expect(a).toBe(b)
  })

  test('computePayloadHash detects 1-character tampering and computeEvidenceHash is order-independent', async () => {
    const t = setup()
    const doc1 = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })
    const doc2 = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/doc-2.pdf',
      extractedText: '[[Page 1]]\nSecond archived document for evidence hashing.',
    })

    const base = makeBaseCandidate(doc1.sourceDocumentId, doc1.contentHash)
    const hash1 = await computePayloadHash(base)
    const tampered = { ...base, title: `${base.title}!` }
    const hash2 = await computePayloadHash(tampered)
    expect(hash1).not.toBe(hash2)

    const evA = await computeEvidenceHash([
      { sourceDocumentId: doc1.sourceDocumentId, contentHash: doc1.contentHash },
      { sourceDocumentId: doc2.sourceDocumentId, contentHash: doc2.contentHash },
      { sourceDocumentId: doc1.sourceDocumentId, contentHash: doc1.contentHash },
    ])
    const evB = await computeEvidenceHash([
      { sourceDocumentId: doc2.sourceDocumentId, contentHash: doc2.contentHash },
      { sourceDocumentId: doc1.sourceDocumentId, contentHash: doc1.contentHash },
    ])
    expect(evA).toBe(evB)
    expect(evA).toHaveLength(64)
  })
})

describe('V3 truth gate', () => {
  test('accepts valid candidate across all 7 Typed Visual Blocks, derives locators, logs gate, and upserts redirects & PRR drafts', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })
    const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      // Pass blank locators so the gate derives them directly from the record
      citations: [
        {
          id: 'cit-1',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
          locator: '',
          url: 'https://untrusted.example/ignored',
          docKind: 'minutes',
        },
        {
          id: 'cit-2',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'The monthly drainage fee increases from $12.50 to $18.75 effective January 1, 2027 across Lafayette Parish.',
          locator: '',
          url: 'https://untrusted.example/ignored',
          docKind: 'minutes',
        },
      ],
    })
    await attestCandidate(t, candidate)

    const res = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate,
      today: TODAY,
      now: NOW,
    })
    expect(res.accepted).toBe(true)
    if (!res.accepted) throw new Error('Expected candidate acceptance')
    expect(res.reasons).toEqual([])
    expect(res.matterId).toBeDefined()
    expect(res.eventId).toBeDefined()

    // Verify locator & URL derived from archived sourceDocument
    const loaded = await t.query(api.v3.public.getMatterBySlug, {
      slug: candidate.slug,
    })
    expect(loaded).not.toBeNull()
    expect(loaded!.events).toHaveLength(1)
    expect(loaded!.events[0].citations[0].locator).toBe('Page 1')
    expect(loaded!.events[0].citations[1].locator).toBe('Page 2')
    expect(loaded!.events[0].citations[0].url).toBe(
      'https://www.lafayettela.gov/records/doc-1.pdf',
    )

    // Verify 7th block: missing_record with pure record_missing + PRR draft
    const missingCandidate: V3CandidatePayload = {
      matterKey: 'lafayette-parish:missing-minutes-2026-11',
      slug: 'lafayette-missing-november-minutes',
      bodySlug: 'lafayette-parish',
      jurisdictionSlug: 'lafayette-parish',
      category: 'other',
      title: 'Lafayette Council November minutes not yet posted',
      plainSummary:
        'Public Parish checked the official council portal and found no posted minutes after the expected window.',
      proposedState: 'record_missing',
      eventKind: 'missing_record',
      eventDay: TODAY,
      anchorType: 'none',
      sourceBasis: 'official_record',
      citations: [],
      visualBlocks: [
        {
          kind: 'missing_record',
          expectedRecord: 'November 2026 Council Minutes',
          checkedSources: [
            {
              name: 'Lafayette OnBase Portal',
              url: 'https://apps.lafayettela.gov/obcouncil',
              checkedAt: NOW,
            },
          ],
          nextCheckDay: '2026-12-25',
          publicRecordsDraftReady: true,
        },
      ],
      priorityScore: 65,
      priorityRationale: 'Overdue minutes past grace period.',
      alertRecommended: false,
      trackerSlugs: [],
      checkedSources: [
        {
          name: 'Lafayette OnBase Portal',
          url: 'https://apps.lafayettela.gov/obcouncil',
          checkedAt: NOW,
        },
      ],
      missingRecordReason: 'Minutes not posted 35 days after hearing.',
      publicRecordsDraft: {
        recipientName: 'Clerk of the Council, Lafayette Consolidated Government',
        subject: 'Louisiana Public Records Request - November 2026 Minutes',
        bodyText:
          'Pursuant to La. R.S. 44:1 et seq., please provide copies of the November 2026 council minutes.',
      },
      writerModel: 'google/gemini-4-neon',
      writerProvider: 'google',
      harnessVersion: 'v3.0.0',
    }
    await attestCandidate(t, missingCandidate)
    const missingRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: missingCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(missingRes.accepted).toBe(true)

    const prrDraft = await t.run(async (ctx) =>
      ctx.db
        .query('v3PublicRecordsDrafts')
        .withIndex('by_matterKey', (q) =>
          q.eq('matterKey', missingCandidate.matterKey),
        )
        .unique(),
    )
    expect(prrDraft?.status).toBe('draft')
    expect(prrDraft?.recipientName).toContain('Clerk of the Council')
  })

  test('rejects paraphrased quote, page-break quote, and marker injection', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })

    // Paraphrased quote
    const paraphrased = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    paraphrased.citations[0] = {
      ...paraphrased.citations[0],
      quote: 'Ordinance PO-042-2026 passed 4-1 giving $1,250,000 to Bayou Civil.',
    }
    await attestCandidate(t, paraphrased)
    const r1 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: paraphrased,
      today: TODAY,
      now: NOW,
    })
    expect(r1.accepted).toBe(false)
    expect(r1.reasons.join(' ')).toMatch(/verbatim/i)

    // Quote crossing page break
    const crossBreak = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    crossBreak.citations[0] = {
      ...crossBreak.citations[0],
      quote: 'drainage repairs. The monthly drainage fee increases',
      locator: '',
    }
    await attestCandidate(t, crossBreak)
    const r2 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: crossBreak,
      today: TODAY,
      now: NOW,
    })
    expect(r2.accepted).toBe(false)
    expect(r2.reasons.join(' ')).toMatch(/page or section break/i)

    // Marker injection
    const injected = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    injected.citations[0] = {
      ...injected.citations[0],
      quote: '[[Page 1]] Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000',
    }
    await attestCandidate(t, injected)
    const r3 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: injected,
      today: TODAY,
      now: NOW,
    })
    expect(r3.accepted).toBe(false)
    expect(r3.reasons.join(' ')).toMatch(/marker/i)
  })

  test('rejects off-by-1-digit money figures in money_breakdown, before_after, and prose', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })

    // Off-by-1 in money_breakdown
    const badMoney = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    badMoney.visualBlocks[0] = {
      kind: 'money_breakdown',
      title: 'Contract award',
      items: [
        {
          label: 'Bayou Civil LLC drainage repairs',
          amountUsd: 1250001,
          amountDisplay: '$1,250,000',
          phase: 'awarded',
          citationId: 'cit-1',
        },
      ],
    }
    await attestCandidate(t, badMoney)
    const r1 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badMoney,
      today: TODAY,
      now: NOW,
    })
    expect(r1.accepted).toBe(false)
    expect(r1.reasons.join(' ')).toMatch(/amountUsd \(1250001\)/)

    // Off-by-1 in before_after
    const badBeforeAfter = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    badBeforeAfter.visualBlocks[1] = {
      kind: 'before_after',
      title: 'Monthly drainage fee',
      metricLabel: 'Residential fee',
      beforeDisplay: '$12.50',
      afterDisplay: '$18.76',
      citationId: 'cit-2',
    }
    await attestCandidate(t, badBeforeAfter)
    const r2 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badBeforeAfter,
      today: TODAY,
      now: NOW,
    })
    expect(r2.accepted).toBe(false)
    expect(r2.reasons.join(' ')).toMatch(/\$18\.76/)

    // Uncited figure in title
    const badTitle = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      title: 'Lafayette Council approves $1,250,001 drainage contract',
    })
    await attestCandidate(t, badTitle)
    const r3 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badTitle,
      today: TODAY,
      now: NOW,
    })
    expect(r3.accepted).toBe(false)
    expect(r3.reasons.join(' ')).toMatch(/\$1,250,001/)
  })

  test('enforces document-type status law (agenda cannot claim approved; payment requires payment/audit; video cannot claim official_record)', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, {
      extractedText: SAMPLE_MINUTES_TEXT,
      docKind: 'agenda',
    })

    // Agenda claiming outcome_verified / adopted
    const agendaOutcome = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    agendaOutcome.citations = agendaOutcome.citations.map((c) => ({
      ...c,
      docKind: 'agenda' as const,
    }))
    await attestCandidate(t, agendaOutcome)
    const r1 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: agendaOutcome,
      today: TODAY,
      now: NOW,
    })
    expect(r1.accepted).toBe(false)
    expect(r1.reasons.join(' ')).toMatch(/eventKind "adopted" requires a minutes/i)

    // Minutes claiming payment_recorded
    const minutesPayment = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      eventKind: 'payment_recorded',
    })
    await attestCandidate(t, minutesPayment)
    const r2 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: minutesPayment,
      today: TODAY,
      now: NOW,
    })
    expect(r2.accepted).toBe(false)
    expect(r2.reasons.join(' ')).toMatch(/payment or audit/i)

    // video_transcript claiming official_record
    const videoAsOfficial = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      sourceBasis: 'official_record',
    })
    videoAsOfficial.citations[0] = {
      ...videoAsOfficial.citations[0],
      docKind: 'video_transcript',
      timestampSec: 862,
    }
    await attestCandidate(t, videoAsOfficial)
    const r3 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: videoAsOfficial,
      today: TODAY,
      now: NOW,
    })
    expect(r3.accepted).toBe(false)
    expect(r3.reasons.join(' ')).toMatch(/meeting_video/)
  })

  test('enforces cross-provider attestation, missing attestation, and tampered payloadHash rejection', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })
    const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      writerProvider: 'claudeAgent',
      writerModel: 'claude-opus-4',
    })

    // Missing attestation
    const noAttest = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate,
      today: TODAY,
      now: NOW,
    })
    expect(noAttest.accepted).toBe(false)
    expect(noAttest.reasons.join(' ')).toMatch(/Missing independent review attestation/i)

    // Same provider family (claudeAgent vs anthropic)
    expect(normalizeProviderFamily('claudeAgent')).toBe('anthropic')
    expect(normalizeProviderFamily('codex')).toBe('openai')
    expect(normalizeProviderFamily('gemini')).toBe('google')
    expect(normalizeProviderFamily('muse')).toBe('meta')

    await attestCandidate(t, candidate, {
      reviewerProvider: 'anthropic',
      reviewerModel: 'claude-sonnet-4',
    })
    const sameProvider = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate,
      today: TODAY,
      now: NOW,
    })
    expect(sameProvider.accepted).toBe(false)
    expect(sameProvider.reasons.join(' ')).toMatch(/provider family "anthropic"/)

    // Attest valid cross-provider, then tamper payload after attestation
    const validCandidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    await attestCandidate(t, validCandidate, {
      reviewerProvider: 'openai',
      reviewerModel: 'gpt-5',
    })
    const tamperedAfterAttest = {
      ...validCandidate,
      plainSummary: `${validCandidate.plainSummary} Extra edited sentence.`,
    }
    const tamperedRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: tamperedAfterAttest,
      today: TODAY,
      now: NOW,
    })
    expect(tamperedRes.accepted).toBe(false)
    expect(tamperedRes.reasons.join(' ')).toMatch(/Missing independent review attestation/i)
  })

  test('rejects HTML/XSS, raw markdown bold, and partisan editorializing', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })

    const xssCandidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      title: 'Lafayette Council <script>alert(1)</script> approves $1,250,000 drainage contract',
      plainSummary:
        'See **bold** details with javascript:void(0) and onclick=bad() for $1,250,000.',
    })
    await attestCandidate(t, xssCandidate)
    const r1 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: xssCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(r1.accepted).toBe(false)
    expect(r1.reasons.join(' ')).toMatch(/HTML tag/)
    expect(r1.reasons.join(' ')).toMatch(/raw markdown bold/)
    expect(r1.reasons.join(' ')).toMatch(/javascript: URI/)
    expect(r1.reasons.join(' ')).toMatch(/onclick handler/)

    const partisan = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      plainSummary:
        'Residents must reject this outrageous $1,250,000 drainage contract and vote no.',
    })
    await attestCandidate(t, partisan)
    const r2 = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: partisan,
      today: TODAY,
      now: NOW,
    })
    expect(r2.accepted).toBe(false)
    expect(r2.reasons.join(' ')).toMatch(/Non-neutral/)
  })

  test('blocks false merges across bodies, mismatched hard anchors, and unconfirmed unanchored updates', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })

    const initial = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    await attestCandidate(t, initial)
    const firstRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: initial,
      today: TODAY,
      now: NOW,
    })
    expect(firstRes.accepted).toBe(true)

    // Wrong bodySlug
    const wrongBody = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      bodySlug: 'orleans-parish',
    })
    await attestCandidate(t, wrongBody, { matterLinkConfirmed: true })
    const rBody = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: wrongBody,
      today: TODAY,
      now: NOW,
    })
    expect(rBody.accepted).toBe(false)
    expect(rBody.reasons.join(' ')).toMatch(/belongs to body "lafayette-parish"/)

    // Different hard anchor without matterLinkConfirmed
    const wrongAnchor = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      anchorType: 'ordinance',
      anchorValue: 'PO-999-2026',
    })
    await attestCandidate(t, wrongAnchor, { matterLinkConfirmed: false })
    const rAnchor = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: wrongAnchor,
      today: TODAY,
      now: NOW,
    })
    expect(rAnchor.accepted).toBe(false)
    expect(rAnchor.reasons.join(' ')).toMatch(/Anti-false-merge/)

    // Unanchored matter update requires matterLinkConfirmed
    const unanchoredInit = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      matterKey: 'lafayette-parish:unanchored-study',
      slug: 'lafayette-unanchored-study',
      anchorType: 'none',
      anchorValue: undefined,
      legacyReceiptSlugs: [],
    })
    await attestCandidate(t, unanchoredInit)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: unanchoredInit,
          today: TODAY,
          now: NOW,
        })
      ).accepted,
    ).toBe(true)

    const unanchoredUpdate = {
      ...unanchoredInit,
      plainSummary:
        'Updated council summary confirming the $1,250,000 drainage award and fee schedule from $12.50 to $18.75.',
    }
    await attestCandidate(t, unanchoredUpdate, { matterLinkConfirmed: false })
    const rUnanchored = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: unanchoredUpdate,
      today: TODAY,
      now: NOW,
    })
    expect(rUnanchored.accepted).toBe(false)
    expect(rUnanchored.reasons.join(' ')).toMatch(/matterLinkConfirmed/)

    // Pure transition & state checks
    expect(isValidMatterTransition('outcome_verified', 'awaiting_record')).toBe(false)
    expect(isValidMatterTransition('upcoming', 'awaiting_record')).toBe(true)
    const pastCommitteeEval = evaluateCandidate({
      candidate: makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
        proposedState: 'in_committee',
        eventKind: 'referred',
        scheduledDay: '2026-12-01',
      }),
      docsById: new Map([
        [
          doc.sourceDocumentId,
          {
            _id: doc.sourceDocumentId,
            contentHash: doc.contentHash,
            extractedText: SAMPLE_MINUTES_TEXT,
            url: 'https://www.lafayettela.gov/records/doc-1.pdf',
            meta: {
              bodySlug: 'lafayette-parish',
              jurisdictionSlug: 'lafayette-parish',
              docKind: 'minutes',
              provenance: 'server_verified',
              url: 'https://www.lafayettela.gov/records/doc-1.pdf',
            },
          },
        ],
      ]),
      existingMatter: null,
      attestation: {
        verdict: 'approved',
        reviewerProvider: 'anthropic',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: false,
      },
      today: TODAY,
    })
    expect(pastCommitteeEval.ok).toBe(false)
    expect(pastCommitteeEval.reasons.join(' ')).toMatch(/in_committee/)
  })
})

describe('durable work queue', () => {
  test('dedupes signals, boosts near-term hearings, enforces lease fencing, reclaims expired leases, and dead-letters after backoff', async () => {
    const t = setup()

    // Enqueue normal job + near-term hearing job (within 7 days) + overdue hunt
    const normal = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'ingest:normal-1',
      jobType: 'ingest_doc',
      bodySlug: 'lafayette-parish',
      priority: 40,
      harnessVersion: 'v3.0.0',
      payloadJson: '{}',
      today: TODAY,
      now: NOW,
    })
    expect(normal.enqueued).toBe(true)
    expect(normal.effectivePriority).toBe(40)

    // Duplicate dedupeKey is idempotent
    const dup = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'ingest:normal-1',
      jobType: 'ingest_doc',
      bodySlug: 'lafayette-parish',
      priority: 40,
      harnessVersion: 'v3.0.0',
      payloadJson: '{}',
      today: TODAY,
      now: NOW,
    })
    expect(dup.enqueued).toBe(false)
    expect(dup.deduped).toBe(true)
    expect(dup.jobId).toBe(normal.jobId)

    const hearingSoon = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'ingest:hearing-soon',
      jobType: 'ingest_doc',
      bodySlug: 'orleans-parish',
      meetingDay: '2026-12-20',
      priority: 50,
      maxAttempts: 2,
      harnessVersion: 'v3.0.0',
      payloadJson: '{}',
      today: TODAY,
      now: NOW,
    })
    expect(hearingSoon.effectivePriority).toBeGreaterThanOrEqual(85)

    // Claim returns highest-priority job first
    const claimed = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'worker-1',
      limit: 1,
      leaseMs: 30_000,
      now: NOW,
    })
    expect(claimed).toHaveLength(1)
    expect(claimed[0].jobId).toBe(hearingSoon.jobId)
    const token = claimed[0].leaseToken

    // Wrong lease token rejected on heartbeat, complete, and fail
    const badHb = await t.mutation(internal.v3.queue.heartbeatLease, {
      jobId: hearingSoon.jobId,
      leaseToken: 'wrong-token',
      now: NOW + 5_000,
    })
    expect(badHb.ok).toBe(false)
    const badComplete = await t.mutation(internal.v3.queue.completeJob, {
      jobId: hearingSoon.jobId,
      leaseToken: 'wrong-token',
      now: NOW + 5_000,
    })
    expect(badComplete.ok).toBe(false)

    // Valid heartbeat extends lease
    const goodHb = await t.mutation(internal.v3.queue.heartbeatLease, {
      jobId: hearingSoon.jobId,
      leaseToken: token,
      leaseMs: 60_000,
      now: NOW + 10_000,
    })
    expect(goodHb.ok).toBe(true)
    expect(goodHb.leaseExpiresAt).toBe(NOW + 70_000)

    // Reclaim after expiry returns job to queued (attempts = 1)
    const reclaimed = await t.mutation(internal.v3.queue.reclaimExpiredLeases, {
      now: NOW + 80_000,
    })
    expect(reclaimed).toEqual({ reclaimed: 1, dead: 0 })

    // Re-claim and fail -> maxAttempts (2) reached -> dead letter
    const reclaimedClaim = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'worker-2',
      limit: 1,
      leaseMs: 30_000,
      now: NOW + 81_000,
    })
    expect(reclaimedClaim[0].jobId).toBe(hearingSoon.jobId)
    expect(reclaimedClaim[0].attempts).toBe(1)

    const failedDead = await t.mutation(internal.v3.queue.failJob, {
      jobId: hearingSoon.jobId,
      leaseToken: reclaimedClaim[0].leaseToken,
      error: 'permanent parse error',
      now: NOW + 82_000,
    })
    expect(failedDead.ok).toBe(true)
    expect(failedDead.status).toBe('dead')
    expect(failedDead.attempts).toBe(2)

    // Claim remaining normal job, fail once -> exponential backoff, then complete
    const claimNormal = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'worker-2',
      limit: 2,
      leaseMs: 30_000,
      now: NOW + 83_000,
    })
    expect(claimNormal).toHaveLength(1)
    expect(claimNormal[0].jobId).toBe(normal.jobId)

    const failOnce = await t.mutation(internal.v3.queue.failJob, {
      jobId: normal.jobId,
      leaseToken: claimNormal[0].leaseToken,
      error: 'transient timeout',
      baseBackoffMs: 10_000,
      now: NOW + 84_000,
    })
    expect(failOnce.ok).toBe(true)
    expect(failOnce.status).toBe('delayed')
    expect(failOnce.availableAt).toBe(NOW + 94_000)

    // Not promoted or claimable before backoff expires
    const promotedTooEarly = await t.mutation(
      internal.v3.queue.promoteDelayedJobs,
      { now: NOW + 90_000 },
    )
    expect(promotedTooEarly.promoted).toBe(0)
    const tooEarly = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'worker-2',
      limit: 5,
      now: NOW + 90_000,
    })
    expect(tooEarly).toHaveLength(0)

    // Promoted and claimable after backoff expires and completes cleanly
    const promotedReady = await t.mutation(
      internal.v3.queue.promoteDelayedJobs,
      { now: NOW + 95_000 },
    )
    expect(promotedReady.promoted).toBe(1)
    const afterBackoff = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'worker-2',
      limit: 5,
      now: NOW + 95_000,
    })
    expect(afterBackoff).toHaveLength(1)
    const completed = await t.mutation(internal.v3.queue.completeJob, {
      jobId: normal.jobId,
      leaseToken: afterBackoff[0].leaseToken,
      now: NOW + 96_000,
    })
    expect(completed.ok).toBe(true)
  })
})

describe('watchers, overdue sweep, and video-to-minutes reconciliation', () => {
  test('holds oversized text instead of enqueuing a prefix under a full record hash', async () => {
    const t = setup()
    for (const text of ['a'.repeat(450_001), '界'.repeat(300_001)]) {
      await expect(seedSourceDoc(t, { extractedText: text })).rejects.toThrow(
        'archive text limit',
      )
    }
    const queued = await t.run((ctx) => ctx.db.query('v3WorkQueue').first())
    expect(queued).toBeNull()
  })

  test('archiveDiscoveredDocument detects new, unchanged, and amended documents', async () => {
    const t = setup()
    const first = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/agenda-12.pdf',
      extractedText: '[[Page 1]]\nOriginal agenda text for December meeting.',
      docKind: 'agenda',
    })
    expect(first.status).toBe('new')
    expect(first.jobId).not.toBeNull()

    const same = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/agenda-12.pdf',
      extractedText: '[[Page 1]]\nOriginal agenda text for December meeting.',
      docKind: 'agenda',
    })
    expect(same.status).toBe('unchanged')
    expect(same.jobId).toBeNull()
    expect(same.sourceDocumentId).toBe(first.sourceDocumentId)

    const amended = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/agenda-12.pdf',
      extractedText:
        '[[Page 1]]\nAmended agenda text with added $500,000 drainage item.',
      docKind: 'agenda',
    })
    expect(amended.status).toBe('amended')
    expect(amended.jobId).not.toBeNull()
    expect(amended.sourceDocumentId).not.toBe(first.sourceDocumentId)
  })

  test('sweepOverdueMatters transitions overdue upcoming -> awaiting_record and leaves in_committee untouched', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, {
      extractedText:
        '[[Page 1]]\nItem 4: Proposed rezoning and $500,000 road study scheduled for public hearing.',
      docKind: 'agenda',
    })

    // 1. Overdue upcoming matter (scheduledDay < TODAY)
    const overdueCandidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      matterKey: 'lafayette-parish:overdue-hearing',
      slug: 'lafayette-overdue-hearing',
      title: 'Lafayette Council schedules $500,000 road study hearing',
      plainSummary:
        'The council placed a $500,000 road study on the December 15 agenda for public hearing.',
      proposedState: 'upcoming',
      eventKind: 'hearing_scheduled',
      eventDay: '2026-12-10',
      scheduledDay: '2026-12-15',
      anchorType: 'docket',
      anchorValue: 'ITEM-4',
      priorityRationale: 'Scheduled $500,000 road study public hearing.',
      legacyReceiptSlugs: [],
      citations: [
        {
          id: 'cit-1',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'Item 4: Proposed rezoning and $500,000 road study scheduled for public hearing.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/doc-1.pdf',
          docKind: 'agenda',
        },
      ],
      visualBlocks: [
        {
          kind: 'action_window',
          actionLabel: 'Public hearing',
          deadlineDay: '2026-12-15',
          howToParticipate: 'Attend at City-Parish Hall.',
          citationId: 'cit-1',
        },
      ],
    })
    await attestCandidate(t, overdueCandidate)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: overdueCandidate,
          today: '2026-12-10',
          now: Date.parse('2026-12-10T12:00:00Z'),
        })
      ).accepted,
    ).toBe(true)

    // 2. in_committee matter (must NEVER be marked overdue)
    const committeeCandidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      matterKey: 'lafayette-parish:in-committee-study',
      slug: 'lafayette-in-committee-study',
      title: 'Road study referred to committee for $500,000 review',
      plainSummary:
        'The $500,000 road study was referred to committee with no vote date set.',
      proposedState: 'in_committee',
      eventKind: 'referred',
      eventDay: '2026-12-10',
      scheduledDay: undefined,
      anchorType: 'docket',
      anchorValue: 'ITEM-5',
      priorityRationale: 'Referred $500,000 road study under committee review.',
      legacyReceiptSlugs: [],
      citations: [
        {
          id: 'cit-1',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'Item 4: Proposed rezoning and $500,000 road study scheduled for public hearing.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/doc-1.pdf',
          docKind: 'agenda',
        },
      ],
      visualBlocks: [],
    })
    await attestCandidate(t, committeeCandidate)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: committeeCandidate,
          today: TODAY,
          now: NOW,
        })
      ).accepted,
    ).toBe(true)

    // Sweep on 2026-12-18
    const sweep = await t.mutation(internal.v3.watchers.sweepOverdueMatters, {
      today: TODAY,
      now: NOW,
    })
    expect(sweep.transitionedToAwaiting).toBe(1)
    expect(sweep.outcomeHuntsEnqueued).toBe(1)

    const overdueAfter = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'lafayette-overdue-hearing',
    })
    expect(overdueAfter?.matter.state).toBe('awaiting_record')
    expect(overdueAfter?.matter.nextCheckAt).toBeGreaterThan(NOW)

    const committeeAfter = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'lafayette-in-committee-study',
    })
    expect(committeeAfter?.matter.state).toBe('in_committee')
  })

  test('automatically creates video_to_minutes correction when official record supersedes meeting video', async () => {
    const t = setup()
    const videoDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/video/2026-12-17',
      extractedText:
        '[[Section 00:14:22]]\nChair announces Ordinance PO-042-2026 passes 3-2 for $1,250,000 drainage work.',
      docKind: 'video_transcript',
    })
    const minutesDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/minutes/2026-12-17.pdf',
      extractedText: SAMPLE_MINUTES_TEXT,
      docKind: 'minutes',
    })

    // First publish meeting_video event (3-2 vote)
    const videoCandidate: V3CandidatePayload = {
      matterKey: 'lafayette-parish:ord-2026-42',
      slug: 'lafayette-drainage-contract-ord-2026-42',
      bodySlug: 'lafayette-parish',
      jurisdictionSlug: 'lafayette-parish',
      category: 'contracts_spending',
      title: 'Lafayette Council votes on $1,250,000 drainage contract',
      plainSummary:
        'From the meeting video, the chair announced Ordinance PO-042-2026 passed 3-2 for $1,250,000.',
      proposedState: 'outcome_verified',
      eventKind: 'voted',
      eventDay: '2026-12-17',
      anchorType: 'ordinance',
      anchorValue: 'PO-042-2026',
      sourceBasis: 'meeting_video',
      citations: [
        {
          id: 'cit-v1',
          sourceDocumentId: videoDoc.sourceDocumentId,
          contentHash: videoDoc.contentHash,
          quote:
            'Chair announces Ordinance PO-042-2026 passes 3-2 for $1,250,000 drainage work.',
          locator: 'Section 00:14:22',
          url: 'https://www.lafayettela.gov/video/2026-12-17',
          docKind: 'video_transcript',
          timestampSec: 862,
        },
      ],
      visualBlocks: [
        {
          kind: 'vote_breakdown',
          outcome: 'passed',
          yes: 3,
          no: 2,
          summary: 'Passed 3-2 per meeting video.',
          citationId: 'cit-v1',
        },
      ],
      priorityScore: 84,
      priorityRationale: 'Major $1,250,000 vote from meeting video.',
      alertRecommended: true,
      trackerSlugs: ['lafayette-drainage'],
      writerModel: 'google/gemini-4-neon',
      writerProvider: 'google',
      harnessVersion: 'v3.0.0',
    }
    await attestCandidate(t, videoCandidate)
    const vRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: videoCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(vRes.accepted).toBe(true)
    if (!vRes.accepted) throw new Error('Expected video event acceptance')

    // Then official minutes arrive showing 4-1 adoption
    const minutesCandidate = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
    )
    await attestCandidate(t, minutesCandidate)
    const mRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: minutesCandidate,
      today: TODAY,
      now: NOW + 3600_000,
    })
    expect(mRes.accepted).toBe(true)
    if (!mRes.accepted) throw new Error('Expected minutes event acceptance')
    expect(mRes.correctionId).toBeDefined()

    const loaded = await t.query(api.v3.public.getMatterBySlug, {
      slug: minutesCandidate.slug,
    })
    expect(loaded?.corrections).toHaveLength(1)
    expect(loaded?.corrections[0].kind).toBe('video_to_minutes')
    expect(loaded?.corrections[0].previousEventId).toBe(vRes.eventId)
    expect(loaded?.corrections[0].newEventId).toBe(mRes.eventId)
    expect(loaded?.events[1].replacesEventId).toBe(vRes.eventId)
  })
})

describe('public queries, feed filtering, legacy redirects, Studio status, and HTTP API', () => {
  test('listFeed excludes awaiting_record and record_missing, boosts imminent hearings, and resolves legacy slugs in O(1)', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })

    // Verified matter (score 86) with legacy slug
    const verified = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    await attestCandidate(t, verified)
    await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: verified,
      today: TODAY,
      now: NOW,
    })

    // Upcoming hearing tomorrow (raw score 68 -> boosted >= 95 in feed!)
    const hearingTomorrow = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      matterKey: 'lafayette-parish:hearing-tomorrow',
      slug: 'lafayette-hearing-tomorrow',
      title: 'Public hearing tomorrow on $1,250,000 drainage project',
      plainSummary:
        'Residents can speak tomorrow on the $1,250,000 drainage work before the council votes.',
      proposedState: 'upcoming',
      eventKind: 'hearing_scheduled',
      eventDay: TODAY,
      scheduledDay: '2026-12-19',
      anchorType: 'docket',
      anchorValue: 'HRG-19',
      priorityScore: 68,
      legacyReceiptSlugs: [],
      citations: [
        {
          id: 'cit-1',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/doc-1.pdf',
          docKind: 'minutes',
        },
      ],
      visualBlocks: [
        {
          kind: 'action_window',
          actionLabel: 'Speak at hearing',
          deadlineDay: '2026-12-19',
          howToParticipate: 'Arrive 15 minutes early.',
          citationId: 'cit-1',
        },
      ],
    })
    await attestCandidate(t, hearingTomorrow)
    await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: hearingTomorrow,
      today: TODAY,
      now: NOW,
    })

    // awaiting_record matter (must NOT appear in main feed)
    const awaiting = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      matterKey: 'lafayette-parish:awaiting-1',
      slug: 'lafayette-awaiting-1',
      plainSummary:
        'Awaiting official minutes on the $1,250,000 Bayou Civil LLC drainage contract.',
      proposedState: 'awaiting_record',
      eventKind: 'notice',
      priorityScore: 99,
      legacyReceiptSlugs: [],
      citations: [
        {
          id: 'cit-1',
          sourceDocumentId: doc.sourceDocumentId,
          contentHash: doc.contentHash,
          quote:
            'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/doc-1.pdf',
          docKind: 'minutes',
        },
      ],
      visualBlocks: [],
    })
    await attestCandidate(t, awaiting)
    const awaitingRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: awaiting,
      today: TODAY,
      now: NOW,
    })
    expect(awaitingRes.accepted).toBe(true)

    // record_missing matter (must NOT appear in main feed)
    const missing = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      matterKey: 'lafayette-parish:missing-1',
      slug: 'lafayette-missing-1',
      title: 'Lafayette minutes missing after vote',
      plainSummary: 'Official minutes have not been posted after the expected window.',
      proposedState: 'record_missing',
      eventKind: 'missing_record',
      priorityScore: 98,
      priorityRationale: 'Official minutes overdue past expected window.',
      legacyReceiptSlugs: [],
      citations: [],
      visualBlocks: [
        {
          kind: 'missing_record',
          expectedRecord: 'December Minutes',
          checkedSources: [
            {
              name: 'Council Portal',
              url: 'https://www.lafayettela.gov/minutes',
              checkedAt: NOW,
            },
          ],
        },
      ],
      checkedSources: [
        {
          name: 'Council Portal',
          url: 'https://www.lafayettela.gov/minutes',
          checkedAt: NOW,
        },
      ],
    })
    await attestCandidate(t, missing)
    const missingRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: missing,
      today: TODAY,
      now: NOW,
    })
    expect(missingRes.accepted).toBe(true)

    const feed = await t.query(api.v3.public.listFeed, { today: TODAY })
    const feedSlugs = feed.map((m) => m.slug)
    expect(feedSlugs).toEqual([
      'lafayette-hearing-tomorrow',
      'lafayette-drainage-contract-ord-2026-42',
    ])
    expect(feed[0].effectiveRankScore).toBeGreaterThanOrEqual(95)
    expect(feedSlugs).not.toContain('lafayette-awaiting-1')
    expect(feedSlugs).not.toContain('lafayette-missing-1')

    const awaitingList = await t.query(api.v3.public.listAwaitingResults, {})
    expect(awaitingList.map((m) => m.slug)).toEqual(['lafayette-awaiting-1'])

    const missingList = await t.query(api.v3.public.listMissingRecords, {})
    expect(missingList.matters.map((m) => m.slug)).toEqual(['lafayette-missing-1'])

    // O(1) legacy slug redirect
    const redirect = await t.query(api.v3.public.resolveLegacyReceiptSlug, {
      legacySlug: 'old-v2-lafayette-drainage-slug',
    })
    expect(redirect).toEqual({
      matterSlug: 'lafayette-drainage-contract-ord-2026-42',
      matterKey: 'lafayette-parish:ord-2026-42',
    })

    // Cutover config defaults and owner-authenticated Studio status
    const defaultConfig = await t.query(api.v3.public.getCutoverConfig, {})
    expect(defaultConfig).toMatchObject({ readerMode: 'v2', alertsMode: 'paused' })

    await expect(
      t.query(api.v3.public.studioNewsroomStatus, {}),
    ).rejects.toThrow()

    const ownerId = await t.run(async (ctx) =>
      ctx.db.insert('users', {
        googleAccountId: 'google-owner-1',
        email: 'owner@publicparish.invalid',
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
        lastSignedInAt: NOW,
      }),
    )
    const asOwner = t.withIdentity({ subject: ownerId })
    await asOwner.mutation(api.v3.public.setCutoverConfig, {
      readerMode: 'v3',
      alertsMode: 'paused',
    })
    const status = await asOwner.query(api.v3.public.studioNewsroomStatus, {})
    expect(status.cutoverConfig.readerMode).toBe('v3')
    expect(status.recentGateLogs.length).toBeGreaterThanOrEqual(4)
  })

  test('newsroom HTTP API enforces distinct worker vs reviewer tokens and supports end-to-end flow', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    // Unauthenticated rejected
    const unauth = await t.fetch('/api/v3/newsroom/claim', {
      method: 'POST',
      body: JSON.stringify({ leaseOwner: 'worker-http' }),
    })
    expect(unauth.status).toBe(401)

    // Worker token cannot call /attest
    const workerOnAttest = await t.fetch('/api/v3/newsroom/attest', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({}),
    })
    expect(workerOnAttest.status).toBe(401)

    // Archive doc via HTTP
    const archiveRes = await t.fetch('/api/v3/newsroom/archive-doc', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/http-minutes.pdf',
        title: 'HTTP Archived Minutes',
        extractedText: SAMPLE_MINUTES_TEXT,
        docKind: 'minutes',
      }),
    })
    expect(archiveRes.status).toBe(200)
    const archived = (await archiveRes.json()) as {
      sourceDocumentId: Id<'v3WorkerDocuments'>
      contentHash: string
      status: string
    }
    expect(archived.status).toBe('new')
    expect(archived.contentHash).toBe(await sha256Hex(SAMPLE_MINUTES_TEXT))

    // Claim job via HTTP
    const claimRes = await t.fetch('/api/v3/newsroom/claim', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ leaseOwner: 'worker-http', limit: 2 }),
    })
    expect(claimRes.status).toBe(200)
    const claimedBody = (await claimRes.json()) as {
      jobs: Array<{ jobId: string; leaseToken: string }>
    }
    expect(claimedBody.jobs).toHaveLength(1)

    // Fetch archived doc via HTTP
    const docRes = await t.fetch('/api/v3/newsroom/doc', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ sourceDocumentId: archived.sourceDocumentId }),
    })
    expect(docRes.status).toBe(200)
    const docBody = (await docRes.json()) as {
      document: { contentHash: string }
    }
    expect(docBody.document.contentHash).toBe(archived.contentHash)

    // Worker-supplied doc from /archive-doc MUST be rejected for official_record outcome + dollars
    const workerOutcomeCandidate = makeBaseCandidate(
      archived.sourceDocumentId,
      archived.contentHash,
    )
    const workerPayloadHash = await computePayloadHash(workerOutcomeCandidate)
    const workerEvidenceHash = await computeEvidenceHash(
      workerOutcomeCandidate.citations.map((c) => ({
        sourceDocumentId: c.sourceDocumentId,
        contentHash: c.contentHash,
      })),
    )
    const workerAttestRes = await t.fetch('/api/v3/newsroom/attest', {
      method: 'POST',
      headers: { Authorization: `Bearer ${REVIEWER_TOKEN}` },
      body: JSON.stringify({
        payloadHash: workerPayloadHash,
        evidenceHash: workerEvidenceHash,
        verdict: 'approved',
        reviewerProvider: 'anthropic',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: false,
        notes: 'Checked quotes.',
        harnessVersion: 'v3.0.0',
      }),
    })
    expect(workerAttestRes.status).toBe(200)
    const workerSubmitRes = await t.fetch('/api/v3/newsroom/submit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        candidate: workerOutcomeCandidate,
        jobId: claimedBody.jobs[0].jobId,
        leaseToken: claimedBody.jobs[0].leaseToken,
      }),
    })
    expect(workerSubmitRes.status).toBe(422)

    // Server-verified archived doc succeeds through HTTP attest + lease-fenced submit
    const serverDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/server-verified-doc.pdf',
        title: 'Server Verified Minutes',
        extractedText: SAMPLE_MINUTES_TEXT + '\nServer verified copy.',
        docKind: 'minutes',
        now: NOW,
      },
    )
    const candidate = makeBaseCandidate(
      serverDoc.sourceDocumentId,
      serverDoc.contentHash,
    )
    candidate.citations = candidate.citations.map((c) => ({
      ...c,
      url: 'https://www.lafayettela.gov/records/server-verified-doc.pdf',
    }))
    const payloadHash = await computePayloadHash(candidate)
    const evidenceHash = await computeEvidenceHash(
      candidate.citations.map((c) => ({
        sourceDocumentId: c.sourceDocumentId,
        contentHash: c.contentHash,
      })),
    )

    const attestRes = await t.fetch('/api/v3/newsroom/attest', {
      method: 'POST',
      headers: { Authorization: `Bearer ${REVIEWER_TOKEN}` },
      body: JSON.stringify({
        payloadHash,
        evidenceHash,
        verdict: 'approved',
        reviewerProvider: 'anthropic',
        reviewerModel: 'claude-sonnet-4',
        matterLinkConfirmed: false,
        notes: 'Checked all quotes and figures.',
        harnessVersion: 'v3.0.0',
      }),
    })
    expect(attestRes.status).toBe(200)

    // Submit candidate via HTTP with active lease fencing (no client today override)
    const submitRes = await t.fetch('/api/v3/newsroom/submit', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        candidate,
        jobId: claimedBody.jobs[0].jobId,
        leaseToken: claimedBody.jobs[0].leaseToken,
      }),
    })
    expect(submitRes.status).toBe(200)
    const submitted = (await submitRes.json()) as { accepted: boolean }
    expect(submitted.accepted).toBe(true)

    // Read matters via HTTP (includes joined v3Bodies contract fields)
    const mattersRes = await t.fetch('/api/v3/newsroom/matters', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({ matterKey: candidate.matterKey }),
    })
    expect(mattersRes.status).toBe(200)
    const mattersBody = (await mattersRes.json()) as {
      matters: Array<{
        slug: string
        outcomeSources: Array<{ label: string; url: string; kind: string }>
        expectedMinutesLagDays: number
        graceDays: number
        allowedHosts: string[]
      }>
      events: Array<unknown>
    }
    expect(mattersBody.matters[0].slug).toBe(candidate.slug)
    expect(mattersBody.matters[0].expectedMinutesLagDays).toBe(21)
    expect(mattersBody.matters[0].graceDays).toBe(14)
    expect(mattersBody.matters[0].allowedHosts).toContain('www.lafayettela.gov')
    expect(mattersBody.matters[0].outcomeSources.length).toBeGreaterThan(0)
    expect(mattersBody.events).toHaveLength(1)

    // Complete job via HTTP
    const completeRes = await t.fetch('/api/v3/newsroom/complete', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        jobId: claimedBody.jobs[0].jobId,
        leaseToken: claimedBody.jobs[0].leaseToken,
      }),
    })
    expect(completeRes.status).toBe(200)

    // Rejects invalid JSON with 400
    const badJson = await t.fetch('/api/v3/newsroom/claim', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: '{not-json',
    })
    expect(badJson.status).toBe(400)

    // Fails closed if V3_REVIEWER_TOKEN === V3_NEWSROOM_TOKEN
    vi.stubEnv('V3_REVIEWER_TOKEN', WORKER_TOKEN)
    const sameTokenRes = await t.fetch('/api/v3/newsroom/attest', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({}),
    })
    expect(sameTokenRes.status).toBe(401)
  })
})

describe('Checkpoint #1 hardening regressions (P0/P1/P2)', () => {
  test('P0: enforces https + host allowlist on archiveDiscoveredDocument, video hosts only for video_transcript, docKind/bodySlug match, and worker_supplied restrictions', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    // Reject http:// and javascript: and disallowed hosts
    await expect(
      t.mutation(internal.v3.watchers.archiveDiscoveredDocument, {
        bodySlug: 'lafayette-parish',
        url: 'http://www.lafayettela.gov/records/insecure.pdf',
        title: 'Insecure HTTP doc',
        extractedText: '[[Page 1]]\nTest text',
        docKind: 'minutes',
        now: NOW,
      }),
    ).rejects.toThrow(/allowed https host/i)

    await expect(
      t.mutation(internal.v3.watchers.archiveDiscoveredDocument, {
        bodySlug: 'lafayette-parish',
        url: 'javascript:alert(1)',
        title: 'XSS scheme',
        extractedText: '[[Page 1]]\nTest text',
        docKind: 'minutes',
        now: NOW,
      }),
    ).rejects.toThrow(/allowed https host/i)

    await expect(
      t.mutation(internal.v3.watchers.archiveDiscoveredDocument, {
        bodySlug: 'lafayette-parish',
        url: 'https://evil.example.com/fake-minutes.pdf',
        title: 'Disallowed host',
        extractedText: '[[Page 1]]\nTest text',
        docKind: 'minutes',
        now: NOW,
      }),
    ).rejects.toThrow(/allowed https host/i)

    // Official video host allowed ONLY for video_transcript
    await expect(
      t.mutation(internal.v3.watchers.archiveDiscoveredDocument, {
        bodySlug: 'lafayette-parish',
        url: 'https://www.youtube.com/watch?v=abc123',
        title: 'YouTube as minutes',
        extractedText: '[[Page 1]]\nNot allowed as minutes',
        docKind: 'minutes',
        now: NOW,
      }),
    ).rejects.toThrow(/allowed https host/i)

    const ytVideo = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.youtube.com/watch?v=abc123',
        title: 'Official Council Livestream Transcript',
        extractedText:
          '[[Section 00:12:34]]\nCouncil voted 4-1 to approve the rezoning ordinance.',
        docKind: 'video_transcript',
        provenance: 'worker_supplied',
        now: NOW,
      },
    )
    expect(ytVideo.status).toBe('new')

    // Worker-supplied video_transcript with sourceBasis=meeting_video and NO dollars succeeds!
    const videoOutcomeCandidate = makeBaseCandidate(
      ytVideo.sourceDocumentId,
      ytVideo.contentHash,
      {
        matterKey: 'lafayette-parish:rezoning-vid-1',
        slug: 'lafayette-rezoning-vid-1',
        title: 'Lafayette Council votes 4-1 to approve rezoning ordinance',
        plainSummary:
          'On the council livestream, members voted 4-1 to approve the rezoning ordinance.',
        proposedState: 'outcome_verified',
        eventKind: 'voted',
        sourceBasis: 'meeting_video',
        priorityRationale: 'Verified council rezoning vote from livestream.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-yt-1',
            sourceDocumentId: ytVideo.sourceDocumentId,
            contentHash: ytVideo.contentHash,
            quote: 'Council voted 4-1 to approve the rezoning ordinance.',
            locator: 'Section 00:12:34',
            url: 'https://www.youtube.com/watch?v=abc123',
            docKind: 'video_transcript',
            timestampSec: 754,
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 4,
            no: 1,
            summary: 'Passed 4-1 per livestream.',
            citationId: 'cit-yt-1',
          },
        ],
      },
    )
    await attestCandidate(t, videoOutcomeCandidate)
    const ytRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: videoOutcomeCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(ytRes.accepted).toBe(true)

    // Worker-supplied notice with NO dollars succeeds!
    const workerNoticeDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/notice-2026.pdf',
        title: 'Public Hearing Notice',
        extractedText:
          '[[Page 1]]\nPublic hearing notice for neighborhood zoning update scheduled December 22, 2026.',
        docKind: 'notice',
        provenance: 'worker_supplied',
        now: NOW,
      },
    )
    const workerNoticeCandidate = makeBaseCandidate(
      workerNoticeDoc.sourceDocumentId,
      workerNoticeDoc.contentHash,
      {
        matterKey: 'lafayette-parish:notice-zoning-1',
        slug: 'lafayette-notice-zoning-1',
        title: 'Lafayette schedules public hearing on neighborhood zoning update',
        plainSummary:
          'A public hearing notice was posted for the neighborhood zoning update on December 22, 2026.',
        proposedState: 'upcoming',
        eventKind: 'notice',
        scheduledDay: '2026-12-22',
        priorityRationale: 'Upcoming public hearing notice for residents.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-n1',
            sourceDocumentId: workerNoticeDoc.sourceDocumentId,
            contentHash: workerNoticeDoc.contentHash,
            quote:
              'Public hearing notice for neighborhood zoning update scheduled December 22, 2026.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/notice-2026.pdf',
            docKind: 'notice',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, workerNoticeCandidate)
    const noticeRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: workerNoticeCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(noticeRes.accepted).toBe(true)

    // Cross-body spoofing (Lafayette archived doc cited under Orleans) MUST reject
    const lafayetteDoc = await seedSourceDoc(t, {
      bodySlug: 'lafayette-parish',
      url: 'https://www.lafayettela.gov/records/cross-body.pdf',
      extractedText: SAMPLE_MINUTES_TEXT,
      docKind: 'minutes',
    })
    const crossBodyCandidate = makeBaseCandidate(
      lafayetteDoc.sourceDocumentId,
      lafayetteDoc.contentHash,
      {
        matterKey: 'orleans-parish:spoof-1',
        slug: 'orleans-spoof-lafayette-doc',
        bodySlug: 'orleans-parish',
        jurisdictionSlug: 'orleans-parish',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, crossBodyCandidate)
    const crossBodyRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: crossBodyCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(crossBodyRes.accepted).toBe(false)
    expect(crossBodyRes.reasons.join(' ')).toMatch(/belongs to body "lafayette-parish"/i)

    // docKind relabeling (archived agenda cited as minutes) MUST reject
    const agendaDoc = await seedSourceDoc(t, {
      bodySlug: 'lafayette-parish',
      url: 'https://www.lafayettela.gov/records/relabel-agenda.pdf',
      extractedText: SAMPLE_MINUTES_TEXT + '\nAgenda copy.',
      docKind: 'agenda',
    })
    const relabeled = makeBaseCandidate(
      agendaDoc.sourceDocumentId,
      agendaDoc.contentHash,
      {
        matterKey: 'lafayette-parish:relabel-1',
        slug: 'lafayette-relabel-1',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, relabeled)
    const relabelRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: relabeled,
      today: TODAY,
      now: NOW,
    })
    expect(relabelRes.accepted).toBe(false)
    expect(relabelRes.reasons.join(' ')).toMatch(/does not match archived docKind "agenda"/i)

    // Missing v3DocumentMeta MUST reject
    const orphanDocId = await t.run(async (ctx) => {
      const source = await ctx.db
        .query('sources')
        .withIndex('by_slug', (q) => q.eq('slug', 'lafayette-parish'))
        .unique()
      return await ctx.db.insert('sourceDocuments', {
        sourceId: source!._id,
        url: 'https://www.lafayettela.gov/records/orphan.pdf',
        title: 'Orphan Doc',
        contentHash: await sha256Hex(SAMPLE_MINUTES_TEXT + '\nOrphan'),
        extractedText: SAMPLE_MINUTES_TEXT + '\nOrphan',
        extractedTextTruncated: false,
        fetchedAt: NOW,
        status: 'fetched',
      })
    })
    const orphanCandidate = makeBaseCandidate(
      orphanDocId,
      await sha256Hex(SAMPLE_MINUTES_TEXT + '\nOrphan'),
      {
        matterKey: 'lafayette-parish:orphan-1',
        slug: 'lafayette-orphan-1',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, orphanCandidate)
    const orphanRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: orphanCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(orphanRes.accepted).toBe(false)
    expect(orphanRes.reasons.join(' ')).toMatch(/missing archived v3DocumentMeta/i)

    // Worker-supplied doc with dollar figure in prose/money_breakdown MUST reject
    const workerDollarDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'lafayette-parish',
        url: 'https://www.lafayettela.gov/records/worker-dollar-notice.pdf',
        title: 'Worker Dollar Notice',
        extractedText:
          '[[Page 1]]\nNotice of $500,000 drainage proposal scheduled for public hearing December 22, 2026.',
        docKind: 'notice',
        provenance: 'worker_supplied',
        now: NOW,
      },
    )
    const workerDollarCandidate = makeBaseCandidate(
      workerDollarDoc.sourceDocumentId,
      workerDollarDoc.contentHash,
      {
        matterKey: 'lafayette-parish:worker-dollar-1',
        slug: 'lafayette-worker-dollar-1',
        title: 'Lafayette considers $500,000 drainage proposal',
        plainSummary: 'Notice of $500,000 drainage proposal scheduled for hearing.',
        proposedState: 'upcoming',
        eventKind: 'notice',
        scheduledDay: '2026-12-22',
        priorityRationale: 'Public hearing on $500,000 proposal.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-wd-1',
            sourceDocumentId: workerDollarDoc.sourceDocumentId,
            contentHash: workerDollarDoc.contentHash,
            quote:
              'Notice of $500,000 drainage proposal scheduled for public hearing December 22, 2026.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/worker-dollar-notice.pdf',
            docKind: 'notice',
          },
        ],
        visualBlocks: [
          {
            kind: 'money_breakdown',
            title: 'Proposed spend',
            items: [
              {
                label: 'Drainage',
                amountUsd: 500_000,
                amountDisplay: '$500,000',
                phase: 'proposed',
                citationId: 'cit-wd-1',
              },
            ],
          },
        ],
      },
    )
    await attestCandidate(t, workerDollarCandidate)
    const workerDollarRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: workerDollarCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(workerDollarRes.accepted).toBe(false)
    expect(workerDollarRes.reasons.join(' ')).toMatch(/worker_supplied/i)
  })

  test('P1: rejects truncated money quote ($12 inside $12 million), NOT_STATED locators, bad amountDisplay/before_after/vote counts, non-https checkedSources, partisan rationale, bad timeline dates, and array caps', async () => {
    const t = setup()
    const scaleDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/scale-test.pdf',
      extractedText:
        '[[Page 1]]\nCouncil adopted Ordinance PO-077-2026 awarding $12 million for coastal levee pumps on a 7-2 vote with a 5% surcharge.',
      docKind: 'minutes',
    })

    // Truncated "$12" inside "$12 million" MUST reject
    const truncatedQuote = makeBaseCandidate(
      scaleDoc.sourceDocumentId,
      scaleDoc.contentHash,
      {
        matterKey: 'lafayette-parish:trunc-1',
        slug: 'lafayette-trunc-1',
        title: 'Lafayette Council awards $12 for coastal levee pumps',
        plainSummary: 'Council adopted Ordinance PO-077-2026 awarding $12.',
        priorityRationale: 'Adopted ordinance.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-t1',
            sourceDocumentId: scaleDoc.sourceDocumentId,
            contentHash: scaleDoc.contentHash,
            quote: 'Council adopted Ordinance PO-077-2026 awarding $12',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/scale-test.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, truncatedQuote)
    const truncRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: truncatedQuote,
      today: TODAY,
      now: NOW,
    })
    expect(truncRes.accepted).toBe(false)
    expect(truncRes.reasons.join(' ')).toMatch(/truncated right before a monetary scale word or percent/i)

    // NOT_STATED locator without marker MUST reject (non-video)
    const unmarkedDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/unmarked.pdf',
      extractedText:
        'Ordinance PO-088-2026 adopted 5-0 awarding $250,000 for drainage maintenance.',
      docKind: 'minutes',
    })
    const noLocatorCandidate = makeBaseCandidate(
      unmarkedDoc.sourceDocumentId,
      unmarkedDoc.contentHash,
      {
        matterKey: 'lafayette-parish:noloc-1',
        slug: 'lafayette-noloc-1',
        title: 'Lafayette Council adopts $250,000 drainage maintenance',
        plainSummary: 'Ordinance PO-088-2026 adopted 5-0 awarding $250,000.',
        priorityRationale: 'Council drainage adoption.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-nl1',
            sourceDocumentId: unmarkedDoc.sourceDocumentId,
            contentHash: unmarkedDoc.contentHash,
            quote:
              'Ordinance PO-088-2026 adopted 5-0 awarding $250,000 for drainage maintenance.',
            locator: 'Not stated',
            url: 'https://www.lafayettela.gov/records/unmarked.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, noLocatorCandidate)
    const noLocRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: noLocatorCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(noLocRes.accepted).toBe(false)
    expect(noLocRes.reasons.join(' ')).toMatch(/lacks a precise locator/i)

    // Video transcript without [[Section]] marker derives Timestamp HH:MM:SS from timestampSec
    const unmarkedVideoDoc = await seedSourceDoc(t, {
      url: 'https://www.youtube.com/watch?v=unmarked99',
      extractedText:
        'Chair: Ordinance PO-089-2026 passes 5-0 for drainage work.',
      docKind: 'video_transcript',
    })
    const tsVideoCandidate = makeBaseCandidate(
      unmarkedVideoDoc.sourceDocumentId,
      unmarkedVideoDoc.contentHash,
      {
        matterKey: 'lafayette-parish:ts-vid-1',
        slug: 'lafayette-ts-vid-1',
        title: 'Lafayette Council approves drainage work 5-0',
        plainSummary: 'Ordinance PO-089-2026 passed 5-0 on the meeting video.',
        sourceBasis: 'meeting_video',
        eventKind: 'voted',
        priorityRationale: 'Meeting video vote record.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-tsv1',
            sourceDocumentId: unmarkedVideoDoc.sourceDocumentId,
            contentHash: unmarkedVideoDoc.contentHash,
            quote: 'Chair: Ordinance PO-089-2026 passes 5-0 for drainage work.',
            locator: 'Not stated',
            url: 'https://www.youtube.com/watch?v=unmarked99',
            docKind: 'video_transcript',
            timestampSec: 3665,
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, tsVideoCandidate)
    const tsRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: tsVideoCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(tsRes.accepted).toBe(true)
    const loadedTs = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'lafayette-ts-vid-1',
    })
    expect(loadedTs?.events[0].citations[0].locator).toBe('Timestamp 01:01:05')

    // Mismatched amountDisplay vs amountUsd, wrong before_after delta, wrong vote counts,
    // partisan priorityRationale, invalid timeline date, javascript: checkedSources, and caps
    const doc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/checks.pdf',
      extractedText: SAMPLE_MINUTES_TEXT + '\nExtra checks copy.',
      docKind: 'minutes',
    })
    const badBlocksCandidate = makeBaseCandidate(
      doc.sourceDocumentId,
      doc.contentHash,
      {
        matterKey: 'lafayette-parish:bad-blocks-1',
        slug: 'lafayette-bad-blocks-1',
        priorityRationale: 'This outrageous $999,999 deal must pass!',
        legacyReceiptSlugs: [],
        checkedSources: [
          { name: 'Bad URL', url: 'javascript:alert(1)', checkedAt: NOW },
        ],
        visualBlocks: [
          {
            kind: 'money_breakdown',
            title: 'Award with wrong display',
            items: [
              {
                label: 'Drainage repairs',
                amountUsd: 1_250_000,
                amountDisplay: '$12.50',
                phase: 'awarded',
                citationId: 'cit-1',
              },
            ],
          },
          {
            kind: 'before_after',
            title: 'Monthly fee',
            metricLabel: 'Fee',
            beforeDisplay: '$12.50',
            beforeValue: 12.5,
            afterDisplay: '$18.75',
            afterValue: 18.75,
            deltaDisplay: '+$99.00 (+200%)',
            citationId: 'cit-2',
          },
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 7,
            no: 2,
            summary: 'Fabricated 7-2 vote.',
            citationId: 'cit-1',
          },
          {
            kind: 'decision_timeline',
            steps: [
              {
                date: '2026-02-30',
                label: 'Invalid calendar date step',
                status: 'completed',
                citationId: 'cit-1',
              },
            ],
          },
        ],
      },
    )
    await attestCandidate(t, badBlocksCandidate)
    const badBlocksRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badBlocksCandidate,
      today: TODAY,
      now: NOW,
    })
    expect(badBlocksRes.accepted).toBe(false)
    const joined = badBlocksRes.reasons.join(' | ')
    expect(joined).toMatch(/priorityRationale/i)
    expect(joined).toMatch(/Non-neutral/i)
    expect(joined).toMatch(/checkedSources\[0\]\.url/i)
    expect(joined).toMatch(/amountDisplay.*does not match amountUsd/i)
    expect(joined).toMatch(/deltaDisplay.*inconsistent/i)
    expect(joined).toMatch(/vote_breakdown\)\.yes \(7\) does not appear/i)
    expect(joined).toMatch(/2026-02-30.*valid YYYY-MM-DD/i)
  })

  test('P1: enforces newest attestation revocation, strict provider/model allowlist, replay/stale/future/transition guards, video non-displacement, slug & redirect ownership, and unanchored-to-anchored confirmation', async () => {
    const t = setup()
    const minutesDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/hardening-minutes.pdf',
      extractedText: SAMPLE_MINUTES_TEXT,
      docKind: 'minutes',
    })
    const videoDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/hardening-video.vtt',
      extractedText:
        '[[Section 00:05:00]]\nOrdinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
      docKind: 'video_transcript',
    })

    // 1. Newer rejected attestation MUST revoke an older approved attestation
    const cRevoked = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:revoked-1',
        slug: 'lafayette-revoked-1',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, cRevoked, { verdict: 'approved' })
    vi.setSystemTime(NOW + 1_000)
    await attestCandidate(t, cRevoked, { verdict: 'rejected' })
    const revokedRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: cRevoked,
      today: TODAY,
      now: NOW + 2_000,
    })
    expect(revokedRes.accepted).toBe(false)
    expect(revokedRes.reasons.join(' ')).toMatch(/verdict is "rejected"/i)

    // 2. Unknown provider family & conflicting provider/model & identical models MUST reject
    const cSpoofProvider = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:spoof-prov-1',
        slug: 'lafayette-spoof-prov-1',
        writerProvider: 'acme-writer',
        writerModel: 'acme-model-1',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, cSpoofProvider, {
      reviewerProvider: 'acme-reviewer',
      reviewerModel: 'acme-model-2',
    })
    const spoofRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: cSpoofProvider,
      today: TODAY,
      now: NOW + 2_000,
    })
    expect(spoofRes.accepted).toBe(false)
    expect(spoofRes.reasons.join(' ')).toMatch(/valid provider family/i)

    const cConflictModel = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:conflict-mod-1',
        slug: 'lafayette-conflict-mod-1',
        writerProvider: 'openai',
        writerModel: 'claude-sonnet-4',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, cConflictModel, {
      reviewerProvider: 'google',
      reviewerModel: 'gemini-4-neon',
    })
    const conflictRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: cConflictModel,
      today: TODAY,
      now: NOW + 2_000,
    })
    expect(conflictRes.accepted).toBe(false)
    expect(conflictRes.reasons.join(' ')).toMatch(/conflicts with model/i)

    // 3. Publish clean baseline, then test replay, stale event, future outcome,
    //    outcome_verified -> upcoming, video non-displacement, and slug collision
    const baseline = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:hardening-base',
        slug: 'lafayette-hardening-base',
        eventDay: '2026-12-17',
        legacyReceiptSlugs: ['legacy-owned-by-base'],
      },
    )
    await attestCandidate(t, baseline)
    const baseRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: baseline,
      today: TODAY,
      now: NOW + 2_000,
    })
    expect(baseRes.accepted).toBe(true)

    // Exact payloadHash replay MUST reject
    const replayRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: baseline,
      today: TODAY,
      now: NOW + 3_000,
    })
    expect(replayRes.accepted).toBe(false)
    expect(replayRes.reasons.join(' ')).toMatch(/Duplicate payloadHash replay/i)

    // Stale eventDay (< 2026-12-17) without correction MUST reject
    const staleUpdate = {
      ...baseline,
      eventDay: '2026-12-10',
      plainSummary:
        'Earlier summary of Ordinance PO-042-2026 awarding $1,250,000 and raising the fee from $12.50 to $18.75.',
    }
    await attestCandidate(t, staleUpdate)
    const staleRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: staleUpdate,
      today: TODAY,
      now: NOW + 3_000,
    })
    expect(staleRes.accepted).toBe(false)
    expect(staleRes.reasons.join(' ')).toMatch(/Stale event rejected/i)

    // Future outcome eventDay (> TODAY) MUST reject
    const futureOutcome = {
      ...baseline,
      matterKey: 'lafayette-parish:future-out-1',
      slug: 'lafayette-future-out-1',
      eventDay: '2026-12-25',
      legacyReceiptSlugs: [],
    }
    await attestCandidate(t, futureOutcome)
    const futureRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: futureOutcome,
      today: TODAY,
      now: NOW + 3_000,
    })
    expect(futureRes.accepted).toBe(false)
    expect(futureRes.reasons.join(' ')).toMatch(/Future outcome rejected/i)

    // outcome_verified -> upcoming without correction MUST reject
    expect(isValidMatterTransition('outcome_verified', 'upcoming')).toBe(false)
    expect(isValidMatterTransition('withdrawn', 'upcoming')).toBe(false)
    expect(
      isValidMatterTransition('outcome_verified', 'upcoming', 'correction'),
    ).toBe(true)

    // meeting_video MUST NOT overwrite/displace an existing official_record outcome
    const videoDisplace = makeBaseCandidate(
      videoDoc.sourceDocumentId,
      videoDoc.contentHash,
      {
        matterKey: baseline.matterKey,
        slug: baseline.slug,
        sourceBasis: 'meeting_video',
        eventKind: 'voted',
        eventDay: TODAY,
        plainSummary:
          'Meeting video shows Ordinance PO-042-2026 awarding $1,250,000 passed 4-1.',
        priorityRationale: 'Video capture of $1,250,000 drainage vote.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-vd1',
            sourceDocumentId: videoDoc.sourceDocumentId,
            contentHash: videoDoc.contentHash,
            quote:
              'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
            locator: 'Section 00:05:00',
            url: 'https://www.lafayettela.gov/records/hardening-video.vtt',
            docKind: 'video_transcript',
            timestampSec: 300,
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, videoDisplace)
    const displaceRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: videoDisplace,
      today: TODAY,
      now: NOW + 4_000,
    })
    expect(displaceRes.accepted).toBe(false)
    expect(displaceRes.reasons.join(' ')).toMatch(/cannot overwrite or displace/i)

    // Slug collision & legacy redirect hijack by another matterKey MUST reject
    const slugCollision = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:other-matter-key',
        slug: baseline.slug,
        legacyReceiptSlugs: ['legacy-owned-by-base'],
      },
    )
    await attestCandidate(t, slugCollision)
    const collisionRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: slugCollision,
      today: TODAY,
      now: NOW + 4_000,
    })
    expect(collisionRes.accepted).toBe(false)
    expect(collisionRes.reasons.join(' ')).toMatch(/already owned by matter/i)
    expect(collisionRes.reasons.join(' ')).toMatch(/Legacy redirect slug/i)

    // Renaming an existing matter's slug records old slug in v3LegacyRedirects
    const renamed = {
      ...baseline,
      slug: 'lafayette-hardening-base-v2',
      eventDay: TODAY,
      legacyReceiptSlugs: [],
    }
    await attestCandidate(t, renamed)
    const renamedRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: renamed,
      today: TODAY,
      now: NOW + 5_000,
    })
    expect(renamedRes.accepted).toBe(true)
    const oldSlugRedirect = await t.query(
      api.v3.public.resolveLegacyReceiptSlug,
      { legacySlug: baseline.slug },
    )
    expect(oldSlugRedirect).toEqual({
      matterSlug: 'lafayette-hardening-base-v2',
      matterKey: baseline.matterKey,
    })

    // Unanchored existing matter receiving a NEW hard anchor MUST require matterLinkConfirmed
    const unanchored = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:unanchored-upgrade-1',
        slug: 'lafayette-unanchored-upgrade-1',
        anchorType: 'none',
        anchorValue: undefined,
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, unanchored)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: unanchored,
          today: TODAY,
          now: NOW + 5_000,
        })
      ).accepted,
    ).toBe(true)

    const attachAnchor = {
      ...unanchored,
      anchorType: 'ordinance' as const,
      anchorValue: 'PO-042-2026',
      eventDay: TODAY,
    }
    await attestCandidate(t, attachAnchor, { matterLinkConfirmed: false })
    const attachRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: attachAnchor,
      today: TODAY,
      now: NOW + 6_000,
    })
    expect(attachRes.accepted).toBe(false)
    expect(attachRes.reasons.join(' ')).toMatch(/matterLinkConfirmed/i)

    // Video-to-minutes with IDENTICAL outcome/summary/tally (only citationId changed) creates NO correction
    const videoSame = makeBaseCandidate(
      videoDoc.sourceDocumentId,
      videoDoc.contentHash,
      {
        matterKey: 'lafayette-parish:vid-same-1',
        slug: 'lafayette-vid-same-1',
        title: 'Lafayette Council adopts $1,250,000 drainage contract',
        plainSummary:
          'Ordinance PO-042-2026 passed 4-1 awarding $1,250,000 to Bayou Civil LLC.',
        sourceBasis: 'meeting_video',
        eventKind: 'adopted',
        eventDay: '2026-12-17',
        priorityRationale: 'Drainage contract adoption of $1,250,000.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-video-id',
            sourceDocumentId: videoDoc.sourceDocumentId,
            contentHash: videoDoc.contentHash,
            quote:
              'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
            locator: 'Section 00:05:00',
            url: 'https://www.lafayettela.gov/records/hardening-video.vtt',
            docKind: 'video_transcript',
            timestampSec: 300,
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 4,
            no: 1,
            summary: 'Adopted 4-1.',
            citationId: 'cit-video-id',
          },
        ],
      },
    )
    await attestCandidate(t, videoSame)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: videoSame,
          today: TODAY,
          now: NOW + 7_000,
        })
      ).accepted,
    ).toBe(true)

    const minutesSame = {
      ...videoSame,
      sourceBasis: 'official_record' as const,
      citations: [
        {
          id: 'cit-minutes-id',
          sourceDocumentId: minutesDoc.sourceDocumentId,
          contentHash: minutesDoc.contentHash,
          quote:
            'Ordinance PO-042-2026 adopted by a 4-1 vote awarding $1,250,000 to Bayou Civil LLC for drainage repairs.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/hardening-minutes.pdf',
          docKind: 'minutes' as const,
        },
      ],
      visualBlocks: [
        {
          kind: 'vote_breakdown' as const,
          outcome: 'passed' as const,
          yes: 4,
          no: 1,
          summary: 'Adopted 4-1.',
          citationId: 'cit-minutes-id',
        },
      ],
    }
    await attestCandidate(t, minutesSame)
    const sameRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: minutesSame,
      today: TODAY,
      now: NOW + 8_000,
    })
    expect(sameRes.accepted).toBe(true)
    if (sameRes.accepted) {
      expect(sameRes.correctionId).toBeUndefined()
    }
  })

  test('P1: delayed queue status prevents starvation by 50 backed-off jobs, fences expired leases on complete/fail/submit, and groups meeting hunts + pastGrace escalation', async () => {
    const t = setup()

    // Chicago time check across UTC midnight (2026-12-19T02:00:00Z is 2026-12-18 20:00 CST)
    expect(chicagoTodayFromMs(Date.parse('2026-12-19T02:00:00Z'))).toBe(
      '2026-12-18',
    )

    // 1. Enqueue 50 high-priority jobs, lease and fail them into 'delayed', then enqueue 1 ready low-priority job
    for (let i = 0; i < 50; i += 1) {
      await t.mutation(internal.v3.queue.enqueueSignal, {
        dedupeKey: `starve-delayed-${i}`,
        jobType: 'ingest_doc',
        bodySlug: 'lafayette-parish',
        priority: 95,
        harnessVersion: 'v3.0.0',
        payloadJson: '{}',
        now: NOW,
      })
    }
    for (let batch = 0; batch < 5; batch += 1) {
      const leased = await t.mutation(internal.v3.queue.claimLease, {
        leaseOwner: 'worker-starve',
        limit: 10,
        leaseMs: 60_000,
        now: NOW,
      })
      for (const job of leased) {
        const failed = await t.mutation(internal.v3.queue.failJob, {
          jobId: job.jobId,
          leaseToken: job.leaseToken,
          error: 'backoff_test',
          baseBackoffMs: 600_000,
          now: NOW + 1_000,
        })
        expect(failed.ok).toBe(true)
        expect(failed.status).toBe('delayed')
      }
    }

    const readyJob = await t.mutation(internal.v3.queue.enqueueSignal, {
      dedupeKey: 'ready-unstarved-job',
      jobType: 'ingest_doc',
      bodySlug: 'lafayette-parish',
      priority: 10,
      harnessVersion: 'v3.0.0',
      payloadJson: '{}',
      now: NOW + 2_000,
    })

    // Ready job is IMMEDIATELY claimed despite 50 higher-priority delayed jobs!
    const claimedReady = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'worker-ready',
      limit: 1,
      leaseMs: 5_000,
      now: NOW + 2_000,
    })
    expect(claimedReady).toHaveLength(1)
    expect(claimedReady[0].jobId).toBe(readyJob.jobId)

    // Expired lease MUST be rejected on completeJob, failJob, AND lease-fenced submitCandidate
    const expiredNow = NOW + 10_000
    const completeExpired = await t.mutation(internal.v3.queue.completeJob, {
      jobId: readyJob.jobId,
      leaseToken: claimedReady[0].leaseToken,
      now: expiredNow,
    })
    expect(completeExpired).toEqual({ ok: false, reason: 'lease_expired' })

    const failExpired = await t.mutation(internal.v3.queue.failJob, {
      jobId: readyJob.jobId,
      leaseToken: claimedReady[0].leaseToken,
      error: 'late_fail',
      now: expiredNow,
    })
    expect(failExpired).toEqual({ ok: false, reason: 'lease_expired' })

    const doc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/lease-fence.pdf',
      extractedText: SAMPLE_MINUTES_TEXT,
      docKind: 'minutes',
    })
    const fencedCandidate = makeBaseCandidate(
      doc.sourceDocumentId,
      doc.contentHash,
      {
        matterKey: 'lafayette-parish:lease-fence-1',
        slug: 'lafayette-lease-fence-1',
        legacyReceiptSlugs: [],
      },
    )
    await attestCandidate(t, fencedCandidate)
    const fencedSubmit = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: fencedCandidate,
      today: TODAY,
      now: expiredNow,
      jobId: readyJob.jobId,
      leaseToken: claimedReady[0].leaseToken,
    })
    expect(fencedSubmit.accepted).toBe(false)
    expect(fencedSubmit.reasons.join(' ')).toMatch(/lease has expired/i)

    // 2. Grouped meeting hunts: 5 matters from 1 meeting produce 1 grouped hunt_outcome job + pastGrace escalation
    const agendaDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/group-agenda.pdf',
      extractedText:
        '[[Page 1]]\nItem 1 through 5: Parish drainage hearings scheduled for November 1, 2026.',
      docKind: 'agenda',
    })
    for (let i = 1; i <= 5; i += 1) {
      const mCandidate = makeBaseCandidate(
        agendaDoc.sourceDocumentId,
        agendaDoc.contentHash,
        {
          matterKey: `lafayette-parish:group-m-${i}`,
          slug: `lafayette-group-m-${i}`,
          title: `Lafayette schedules drainage hearing item ${i}`,
          plainSummary: `Parish drainage hearing item ${i} scheduled for November 1, 2026.`,
          proposedState: 'upcoming',
          eventKind: 'hearing_scheduled',
          eventDay: '2026-10-25',
          scheduledDay: '2026-11-01',
          anchorType: 'docket',
          anchorValue: `GRP-${i}`,
          priorityRationale: 'Scheduled parish drainage hearing.',
          legacyReceiptSlugs: [],
          citations: [
            {
              id: 'cit-g1',
              sourceDocumentId: agendaDoc.sourceDocumentId,
              contentHash: agendaDoc.contentHash,
              quote:
                'Item 1 through 5: Parish drainage hearings scheduled for November 1, 2026.',
              locator: 'Page 1',
              url: 'https://www.lafayettela.gov/records/group-agenda.pdf',
              docKind: 'agenda',
            },
          ],
          visualBlocks: [],
        },
      )
      await attestCandidate(t, mCandidate)
      const res = await t.mutation(internal.v3.gate.submitCandidate, {
        candidate: mCandidate,
        today: '2026-10-25',
        now: Date.parse('2026-10-25T12:00:00Z'),
      })
      expect(res.accepted).toBe(true)
    }

    // Sweep on 2026-12-18 (past 2026-11-01 + 21d lag + 14d grace = 2026-12-06!)
    const sweep = await t.mutation(internal.v3.watchers.sweepOverdueMatters, {
      today: TODAY,
      now: NOW,
    })
    expect(sweep.transitionedToAwaiting).toBe(5)
    expect(sweep.outcomeHuntsEnqueued).toBe(1)

    const groupedJob = await t.run(async (ctx) =>
      ctx.db
        .query('v3WorkQueue')
        .withIndex('by_dedupeKey', (q) =>
          q.eq('dedupeKey', `hunt:lafayette-parish:2026-11-01:${TODAY}`),
        )
        .unique(),
    )
    expect(groupedJob).not.toBeNull()
    const payload = JSON.parse(groupedJob!.payloadJson) as {
      matterKeys: string[]
      pastGrace: boolean
    }
    expect(payload.matterKeys).toHaveLength(5)
    expect(payload.pastGrace).toBe(true)

    // Verify in_committee clears scheduledDay and expectedOutcomeByDay
    const toCommittee = makeBaseCandidate(
      agendaDoc.sourceDocumentId,
      agendaDoc.contentHash,
      {
        matterKey: 'lafayette-parish:group-m-1',
        slug: 'lafayette-group-m-1',
        title: 'Lafayette drainage hearing item 1 sent to committee',
        plainSummary: 'Item 1 was sent to committee without a vote date.',
        proposedState: 'in_committee',
        eventKind: 'referred',
        eventDay: TODAY,
        scheduledDay: undefined,
        anchorType: 'docket',
        anchorValue: 'GRP-1',
        priorityRationale: 'Referred to committee.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-g1',
            sourceDocumentId: agendaDoc.sourceDocumentId,
            contentHash: agendaDoc.contentHash,
            quote:
              'Item 1 through 5: Parish drainage hearings scheduled for November 1, 2026.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/group-agenda.pdf',
            docKind: 'agenda',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, toCommittee)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: toCommittee,
          today: TODAY,
          now: NOW + 1_000,
        })
      ).accepted,
    ).toBe(true)
    const commMatter = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'lafayette-group-m-1',
    })
    expect(commMatter?.matter.state).toBe('in_committee')
    expect(commMatter?.matter.scheduledDay).toBeUndefined()
    expect(commMatter?.matter.expectedOutcomeByDay).toBeUndefined()

    // Cron entry point sweepOverdueMattersCron runs cleanly with no args
    const cronSweep = await t.mutation(
      internal.v3.watchers.sweepOverdueMattersCron,
      {},
    )
    expect(cronSweep.transitionedToAwaiting).toBeGreaterThanOrEqual(0)

    // HTTP error responses are sanitized (never echo raw Convex internal errors)
    const badHostHttp = await t.fetch('/api/v3/newsroom/archive-doc', {
      method: 'POST',
      headers: { Authorization: `Bearer ${WORKER_TOKEN}` },
      body: JSON.stringify({
        bodySlug: 'lafayette-parish',
        url: 'https://evil.example.net/bad.pdf',
        title: 'Bad Host',
        extractedText: '[[Page 1]]\nText',
        docKind: 'minutes',
      }),
    })
    expect(badHostHttp.status).toBe(400)
    const badHostBody = (await badHostHttp.json()) as { error: string }
    expect(badHostBody.error).toBe('archive_failed')
  })

  test('P1/P2: enforces per-eventKind docKind matrix, strict record_missing exception, compound jurisdiction feed ordering, and newest-first history cap in getMatterBySlug', async () => {
    const t = setup()
    const minutesDoc = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/matrix-minutes.pdf',
      extractedText:
        '[[Page 1]]\nCouncil approved audit review and contract report for $1,250,000 drainage work.',
      docKind: 'minutes',
    })
    const agendaNoDefer = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/matrix-agenda-1.pdf',
      extractedText:
        '[[Page 1]]\nItem 3: Proposed $500,000 drainage repair ordinance for council consideration.',
      docKind: 'agenda',
    })
    const agendaWithDefer = await seedSourceDoc(t, {
      url: 'https://www.lafayettela.gov/records/matrix-agenda-2.pdf',
      extractedText:
        '[[Page 1]]\nItem 4: Proposed $500,000 drainage repair ordinance was deferred to next month.',
      docKind: 'agenda',
    })

    // audit_finding backed only by minutes MUST reject
    const badAudit = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:bad-audit-1',
        slug: 'lafayette-bad-audit-1',
        title: 'Audit finding on $1,250,000 drainage work',
        plainSummary: 'Audit finding cited to minutes instead of audit report.',
        eventKind: 'audit_finding',
        priorityRationale: 'Drainage audit review.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-ma1',
            sourceDocumentId: minutesDoc.sourceDocumentId,
            contentHash: minutesDoc.contentHash,
            quote:
              'Council approved audit review and contract report for $1,250,000 drainage work.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/matrix-minutes.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, badAudit)
    const badAuditRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badAudit,
      today: TODAY,
      now: NOW,
    })
    expect(badAuditRes.accepted).toBe(false)
    expect(badAuditRes.reasons.join(' ')).toMatch(/audit_finding requires at least one audit citation/i)

    // deferred cited to agenda WITHOUT deferral text MUST reject
    const badDefer = makeBaseCandidate(
      agendaNoDefer.sourceDocumentId,
      agendaNoDefer.contentHash,
      {
        matterKey: 'lafayette-parish:bad-defer-1',
        slug: 'lafayette-bad-defer-1',
        title: 'Lafayette defers $500,000 drainage ordinance',
        plainSummary: 'Council deferred the $500,000 drainage ordinance.',
        proposedState: 'deferred',
        eventKind: 'deferred',
        priorityRationale: 'Deferred drainage ordinance.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-ad1',
            sourceDocumentId: agendaNoDefer.sourceDocumentId,
            contentHash: agendaNoDefer.contentHash,
            quote:
              'Item 3: Proposed $500,000 drainage repair ordinance for council consideration.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/matrix-agenda-1.pdf',
            docKind: 'agenda',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, badDefer)
    const badDeferRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badDefer,
      today: TODAY,
      now: NOW,
    })
    expect(badDeferRes.accepted).toBe(false)
    expect(badDeferRes.reasons.join(' ')).toMatch(/explicitly stating deferral or withdrawal/i)

    // deferred cited to agenda WITH explicit deferral text succeeds
    const goodDefer = makeBaseCandidate(
      agendaWithDefer.sourceDocumentId,
      agendaWithDefer.contentHash,
      {
        matterKey: 'lafayette-parish:good-defer-1',
        slug: 'lafayette-good-defer-1',
        title: 'Lafayette defers $500,000 drainage ordinance',
        plainSummary: 'Agenda notes the $500,000 drainage ordinance was deferred.',
        proposedState: 'deferred',
        eventKind: 'deferred',
        priorityRationale: 'Deferred $500,000 drainage ordinance.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-ad2',
            sourceDocumentId: agendaWithDefer.sourceDocumentId,
            contentHash: agendaWithDefer.contentHash,
            quote:
              'Item 4: Proposed $500,000 drainage repair ordinance was deferred to next month.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/matrix-agenda-2.pdf',
            docKind: 'agenda',
          },
        ],
        visualBlocks: [],
      },
    )
    await attestCandidate(t, goodDefer)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: goodDefer,
          today: TODAY,
          now: NOW,
        })
      ).accepted,
    ).toBe(true)

    // record_missing with wrong eventKind (notice instead of missing_record) and 0 citations MUST reject
    const badMissing = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:bad-missing-1',
        slug: 'lafayette-bad-missing-1',
        title: 'Missing minutes notice',
        plainSummary: 'Minutes missing.',
        proposedState: 'record_missing',
        eventKind: 'notice',
        priorityRationale: 'Missing minutes.',
        legacyReceiptSlugs: [],
        citations: [],
        checkedSources: [
          {
            name: 'Council Portal',
            url: 'https://www.lafayettela.gov/minutes',
            checkedAt: NOW,
          },
        ],
        visualBlocks: [
          {
            kind: 'missing_record',
            expectedRecord: 'Minutes',
            checkedSources: [
              {
                name: 'Council Portal',
                url: 'https://www.lafayettela.gov/minutes',
                checkedAt: NOW,
              },
            ],
          },
        ],
      },
    )
    await attestCandidate(t, badMissing)
    const badMissingRes = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate: badMissing,
      today: TODAY,
      now: NOW,
    })
    expect(badMissingRes.accepted).toBe(false)
    expect(badMissingRes.reasons.join(' ')).toMatch(/requires eventKind "missing_record"/i)

    // P2: listFeed factors latestEventDay recency for resolved outcomes and filters jurisdictionSlug via compound index
    const staleOutcome = makeBaseCandidate(
      minutesDoc.sourceDocumentId,
      minutesDoc.contentHash,
      {
        matterKey: 'lafayette-parish:stale-outcome-1',
        slug: 'lafayette-stale-outcome-1',
        title: 'Older $1,250,000 drainage contract award',
        plainSummary: 'Older contract award for $1,250,000 drainage work.',
        proposedState: 'outcome_verified',
        eventKind: 'contract_awarded',
        eventDay: '2026-09-01',
        priorityScore: 80,
        priorityRationale: 'Older $1,250,000 contract award.',
        legacyReceiptSlugs: [],
        citations: [
          {
            id: 'cit-so1',
            sourceDocumentId: minutesDoc.sourceDocumentId,
            contentHash: minutesDoc.contentHash,
            quote:
              'Council approved audit review and contract report for $1,250,000 drainage work.',
            locator: 'Page 1',
            url: 'https://www.lafayettela.gov/records/matrix-minutes.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
      },
    )
    const freshOutcome = {
      ...staleOutcome,
      matterKey: 'lafayette-parish:fresh-outcome-1',
      slug: 'lafayette-fresh-outcome-1',
      title: 'Fresh $1,250,000 drainage contract award',
      eventDay: '2026-12-17',
      priorityScore: 80,
    }
    await attestCandidate(t, staleOutcome)
    await attestCandidate(t, freshOutcome)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: staleOutcome,
          today: TODAY,
          now: NOW,
        })
      ).accepted,
    ).toBe(true)
    expect(
      (
        await t.mutation(internal.v3.gate.submitCandidate, {
          candidate: freshOutcome,
          today: TODAY,
          now: NOW + 1_000,
        })
      ).accepted,
    ).toBe(true)

    const lafFeed = await t.query(api.v3.public.listFeed, {
      today: TODAY,
      jurisdictionSlug: 'lafayette-parish',
      limit: 10,
    })
    const freshIdx = lafFeed.findIndex(
      (m) => m.slug === 'lafayette-fresh-outcome-1',
    )
    const staleIdx = lafFeed.findIndex(
      (m) => m.slug === 'lafayette-stale-outcome-1',
    )
    expect(freshIdx).toBeGreaterThanOrEqual(0)
    expect(staleIdx).toBeGreaterThan(freshIdx)
    expect(lafFeed[freshIdx].effectiveRankScore).toBeGreaterThan(
      lafFeed[staleIdx].effectiveRankScore,
    )

    // P2: getMatterBySlug returns newest 100 events in chronological order (desc take 100 then reverse)
    const loadedFresh = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'lafayette-fresh-outcome-1',
    })
    expect(loadedFresh).not.toBeNull()
    expect(loadedFresh?.events).toHaveLength(1)
  })
})

describe('V3 packet and amendment regressions', () => {
  test('a one-document poll rotates links and detects a replacement at a known URL', async () => {
    const t = setup()
    const urls = ['a', 'b', 'c'].map(key => 'https://www.lafayettela.gov/records/' + key + '.pdf')
    const select = (now: number) => t.mutation(internal.v3.watchers.selectPollUrls, {
      bodySlug: 'lafayette-parish', urls: [...urls, urls[0]], limit: 1, now,
    })
    const first = await seedSourceDoc(t, { url: urls[0], extractedText: SAMPLE_MINUTES_TEXT })
    // B fails. The next poll must still recheck A, then give C a turn.
    expect(await select(NOW + 1)).toEqual([urls[1]])
    expect(await select(NOW + 2)).toEqual([urls[0]])
    const same = await seedSourceDoc(t, { url: urls[0], extractedText: SAMPLE_MINUTES_TEXT })
    expect(same.jobId).toBeNull()
    expect(await select(NOW + 3)).toEqual([urls[2]])
    expect(await select(NOW + 4)).toEqual([urls[1]])
    expect(await select(NOW + 5)).toEqual([urls[0]])
    const revised = await seedSourceDoc(t, { url: urls[0], extractedText: SAMPLE_MINUTES_TEXT + '\nAmended.' })
    expect(revised.status).toBe('amended')
    expect(revised.jobId).not.toBeNull()
    expect(revised.sourceDocumentId).not.toBe(first.sourceDocumentId)
    expect(await select(NOW + 6)).toEqual([urls[2]])
  })

  test('archived OCR lines produce the same locators for the writer and publication check', async () => {
    const t = setup()
    const raw = SAMPLE_MINUTES_TEXT.replace(/\[\[Page \d\]\]\n/g, '')
    const doc = await seedSourceDoc(t, { extractedText: raw })
    const fetched = await t.query(internal.v3.public.getSourceDocumentForNewsroom, {sourceDocumentId: doc.sourceDocumentId})
    expect(fetched?.extractedText).toBe('[[Section archive lines 1-3]]\n' + raw)
    expect(fetched?.contentHash).toBe(await sha256Hex(raw))
    const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    for (const ref of candidate.citations) ref.locator = 'Section archive lines 1-3'
    await attestCandidate(t, candidate)
    const res = await t.mutation(internal.v3.gate.submitCandidate, {candidate, today:TODAY, now:NOW})
    expect(res.reasons).toEqual([])
    expect(res.accepted).toBe(true)
  })

  test('repeated quotes may cite the later page only if the full quote matches it', async () => {
    const t = setup()
    const doc = await seedSourceDoc(t, {extractedText: SAMPLE_MINUTES_TEXT + '\n[[Page 3]]\n' + SAMPLE_MINUTES_TEXT.split('\n')[2]})
    const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    for (const page of [2, 3]) {
      candidate.citations[0].locator = 'Page ' + page
      await attestCandidate(t, candidate)
      const res = await t.mutation(internal.v3.gate.submitCandidate, {candidate, today:TODAY, now:NOW})
      expect(res.accepted).toBe(page === 3)
      if (page === 2) expect(res.reasons.join(' ')).toMatch(/does not match record locator/)
    }
  })
})

test('a recorded vote for a motion needs a matching tally and cannot include advocacy', async () => {
  const t = setup()
  const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })
  for (const [summary, accepted] of [
    ['Vote for the contract.', false],
    ['The minutes recorded a 5-0 vote for the contract.', false],
    ['The minutes recorded a 4-1 vote for the contract. Vote for renewal.', false],
    ['The minutes recorded a 4-1 vote for the contract.', true],
  ] as const) {
    const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
      plainSummary: summary,
    })
    await attestCandidate(t, candidate)
    const res = await t.mutation(internal.v3.gate.submitCandidate, { candidate, today: TODAY, now: NOW })
    expect(res.accepted).toBe(accepted)
    if (!accepted) expect(res.reasons.join(' ')).toMatch(/Non-neutral/)
  }
})

test('matches spaced dollar groups in a citation and prose without accepting their prefix', async () => {
  const t = setup()
  const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT.replace('$1,250,000', '$1, 250, 000') })
  const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
  candidate.citations[0].quote = candidate.citations[0].quote.replace('$1,250,000', '$1, 250, 000')
  for (const figure of ['$1', '$1,250', '$1,250,001', '$1, 250, 000']) {
    candidate.plainSummary = 'The council awarded ' + figure + ' for drainage.'
    await attestCandidate(t, candidate)
    const result = await t.mutation(internal.v3.gate.submitCandidate, {candidate, today:TODAY, now:NOW})
    expect(result.accepted).toBe(figure === '$1, 250, 000')
  }
})

test('page counts can precede item B but a scale across pages still blocks a truncated quote', async () => {
  for (const [ending, next, accepted] of [
    ['PAGE 7 OF 12', 'B. Public works', true],
    ['Budget of $12', 'million for repairs', false],
    ['Budget of $12', 'B for repairs', false],
  ] as const) {
    const t = setup()
    const doc = await seedSourceDoc(t, {
      extractedText: SAMPLE_MINUTES_TEXT + '\n' + ending + '\n[[Page 3]]\n' + next,
    })
    const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    candidate.citations.push({ ...candidate.citations[1], id:'extra', quote:ending })
    await attestCandidate(t, candidate)
    const result = await t.mutation(internal.v3.gate.submitCandidate, {candidate, today:TODAY, now:NOW})
    expect(result.accepted).toBe(accepted)
    if (!accepted) expect(result.reasons.join(' ')).toMatch(/truncated right before/)
  }
})

test('old story links follow the same matter after the address changes', async () => {
  const t = setup()
  const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })
  const candidate = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
  await attestCandidate(t, candidate)
  const original = await t.mutation(internal.v3.gate.submitCandidate, {candidate, today:TODAY, now:NOW})
  if (!original.accepted) throw new Error(original.reasons.join(', '))
  await t.run(async ctx => {
    await ctx.db.insert('v3LegacyRedirects', {
      legacySlug: candidate.slug, matterSlug: 'intermediate', matterKey: candidate.matterKey, createdAt: NOW,
    })
    await ctx.db.patch('v3Matters', original.matterId, {slug:'renamed-twice'})
  })
  const data = await t.query(api.v3.public.getMatterBySlug, {slug:candidate.slug})
  expect(data?.matter.slug).toBe('renamed-twice')
  expect(data?.matter.matterKey).toBe(candidate.matterKey)
  expect(await t.query(api.v3.public.getMatterBySlug, {slug:'unrelated'})).toBeNull()
})

test('a table needs a verified scale on the same page and keeps its magnitude', async () => {
  const header = 'Fiscal statement (millions)'
  const row = 'Total adjustments ($404.063)\nNet balance $565.058'
  for (const example of [
    {
      title: 'Separate cited heading',
      amount: '$565.058 million',
      accept: true,
    },
    {
      title: 'Heading on another page',
      amount: '$565.058 million',
      split: true,
      accept: false,
    },
    {
      title: 'Heading present but not cited',
      amount: '$565.058 million',
      omit: true,
      accept: false,
    },
    {
      title: 'No scale borrowing across units',
      amount: '$565.058 million',
      mixed: 'Other funds (thousands)',
      accept: false,
    },
    {
      title: 'Different plain unit',
      amount: '$565.058 million',
      mixed: 'Dollars in thousands',
      accept: false,
    },
    { title: 'Unscaled claim', amount: '$565.058', accept: false },
    { title: 'Wrong magnitude', amount: '$565.058 billion', accept: false },
  ]) {
    const t = setup()
    const extractedText = [
      '[[Page 1]]',
      header,
      ...(example.split ? ['[[Page 2]]'] : []),
      ...(example.mixed ? [example.mixed] : []),
      row,
    ].join('\n')
    const doc = await seedSourceDoc(t, { extractedText })
    const base = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash)
    const ref = base.citations[0]
    const candidate = {
      ...base,
      proposedState: 'awaiting_record' as const,
      eventKind: 'notice' as const,
      title: 'Fiscal statement',
      plainSummary: 'The balance was ' + example.amount + '.',
      priorityRationale: 'Budget update',
      visualBlocks: [],
      citations: [
        { ...ref, quote: row, locator: example.split ? 'Page 2' : 'Page 1' },
        ...(example.omit ? [] : [{ ...ref, id: 'units', quote: header }]),
      ],
    }
    await attestCandidate(t, candidate)
    const result = await t.mutation(internal.v3.gate.submitCandidate, {
      candidate,
      today: TODAY,
      now: NOW,
    })
    expect(
      result.accepted,
      example.title + ' ' + result.reasons.join(' '),
    ).toBe(example.accept)
    if (!example.accept)
      expect(result.reasons.join(' ')).toMatch(/Dollar figure/)
  }
})

test('priority score floors hide routine items (<65) from feed and awaiting while preserving direct access and gating alertEligible at >=80', async () => {
  const t = setup()
  const doc = await seedSourceDoc(t, { extractedText: SAMPLE_MINUTES_TEXT })

  // 1. Low-priority upcoming hearing tomorrow (< 65): must stay out of listFeed and never boost to 95
  const lowUpcoming = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
    matterKey: 'lafayette-parish:routine-variance-tomorrow',
    slug: 'lafayette-routine-variance-tomorrow',
    title: 'Single-parcel setback variance hearing on $1,250,000 drainage street',
    plainSummary:
      'Routine variance scheduled tomorrow alongside the $1,250,000 drainage docket.',
    proposedState: 'upcoming',
    eventKind: 'hearing_scheduled',
    eventDay: TODAY,
    scheduledDay: '2026-12-19',
    priorityScore: 55,
    alertRecommended: true,
    legacyReceiptSlugs: [],
    visualBlocks: [],
  })
  await attestCandidate(t, lowUpcoming)
  const lowUpcomingRes = await t.mutation(internal.v3.gate.submitCandidate, {
    candidate: lowUpcoming,
    today: TODAY,
    now: NOW,
  })
  expect(lowUpcomingRes.accepted).toBe(true)

  // 2. Low-priority awaiting record (< 65): must stay out of listAwaitingResults
  const lowAwaiting = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
    matterKey: 'lafayette-parish:routine-equipment-awaiting',
    slug: 'lafayette-routine-equipment-awaiting',
    title: 'Routine truck purchase awaiting record ($1,250,000 context)',
    plainSummary: 'Routine item referencing $1,250,000 in the packet.',
    proposedState: 'awaiting_record',
    eventKind: 'notice',
    eventDay: TODAY,
    priorityScore: 62,
    alertRecommended: false,
    legacyReceiptSlugs: [],
    visualBlocks: [],
  })
  await attestCandidate(t, lowAwaiting)
  const lowAwaitingRes = await t.mutation(internal.v3.gate.submitCandidate, {
    candidate: lowAwaiting,
    today: TODAY,
    now: NOW,
  })
  expect(lowAwaitingRes.accepted).toBe(true)

  // 3. Mid-priority verified outcome (72, alertRecommended=true): visible in feed, NOT alertEligible (< 80)
  const midOutcome = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
    matterKey: 'lafayette-parish:mid-priority-outcome',
    slug: 'lafayette-mid-priority-outcome',
    priorityScore: 72,
    alertRecommended: true,
    legacyReceiptSlugs: [],
  })
  await attestCandidate(t, midOutcome)
  const midOutcomeRes = await t.mutation(internal.v3.gate.submitCandidate, {
    candidate: midOutcome,
    today: TODAY,
    now: NOW,
  })
  expect(midOutcomeRes.accepted).toBe(true)

  // 4. High-priority verified outcome (85, alertRecommended=true): visible in feed AND alertEligible
  const highOutcome = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
    matterKey: 'lafayette-parish:high-priority-outcome',
    slug: 'lafayette-high-priority-outcome',
    priorityScore: 85,
    alertRecommended: true,
    legacyReceiptSlugs: [],
  })
  await attestCandidate(t, highOutcome)
  const highOutcomeRes = await t.mutation(internal.v3.gate.submitCandidate, {
    candidate: highOutcome,
    today: TODAY,
    now: NOW,
  })
  expect(highOutcomeRes.accepted).toBe(true)

  // 5. High-priority awaiting record (78): visible in listAwaitingResults
  const highAwaiting = makeBaseCandidate(doc.sourceDocumentId, doc.contentHash, {
    matterKey: 'lafayette-parish:major-project-awaiting',
    slug: 'lafayette-major-project-awaiting',
    title: 'Major $1,250,000 drainage award awaiting minutes',
    plainSummary: 'Major drainage item for $1,250,000 awaiting minutes.',
    proposedState: 'awaiting_record',
    eventKind: 'notice',
    eventDay: TODAY,
    priorityScore: 78,
    alertRecommended: false,
    legacyReceiptSlugs: [],
    visualBlocks: [],
  })
  await attestCandidate(t, highAwaiting)
  await t.mutation(internal.v3.gate.submitCandidate, {
    candidate: highAwaiting,
    today: TODAY,
    now: NOW,
  })

  const feed = await t.query(api.v3.public.listFeed, { today: TODAY, limit: 20 })
  expect(feed.map((m) => m.slug)).toEqual([
    'lafayette-high-priority-outcome',
    'lafayette-mid-priority-outcome',
  ])

  const filteredFeed = await t.query(api.v3.public.listFeed, {
    today: TODAY,
    categories: ['contracts_spending'],
    limit: 20,
  })
  expect(filteredFeed.map((m) => m.slug)).toEqual([
    'lafayette-high-priority-outcome',
    'lafayette-mid-priority-outcome',
  ])

  const awaiting = await t.query(api.v3.public.listAwaitingResults, { limit: 20 })
  expect(awaiting.map((m) => m.slug)).toEqual(['lafayette-major-project-awaiting'])

  // Direct matter URL still resolves for <65 items, and alertEligible requires >=80
  const lowDetail = await t.query(api.v3.public.getMatterBySlug, {
    slug: 'lafayette-routine-variance-tomorrow',
  })
  expect(lowDetail?.matter.alertEligible).toBe(false)

  const midDetail = await t.query(api.v3.public.getMatterBySlug, {
    slug: 'lafayette-mid-priority-outcome',
  })
  expect(midDetail?.matter.alertEligible).toBe(false)

  const highDetail = await t.query(api.v3.public.getMatterBySlug, {
    slug: 'lafayette-high-priority-outcome',
  })
  expect(highDetail?.matter.alertEligible).toBe(true)
})
