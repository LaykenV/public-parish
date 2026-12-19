import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import schema from '../../convex/schema'
import { modules } from '../../convex/test.setup'
import { computeEvidenceHash, computePayloadHash } from '../../convex/v3/hash'
import type {
  V3CandidatePayload,
  V3VisualBlock,
} from '../../convex/v3/validators'

const NOW = Date.parse('2026-12-18T14:00:00Z')
const TODAY = '2026-12-18'
const EARLIER_PUBLISHED_DAY = '2026-11-01'

function setup() {
  return convexTest({ schema, modules, transactionLimits: true })
}
type Harness = ReturnType<typeof setup>

async function attestCandidate(
  t: Harness,
  candidate: V3CandidatePayload,
  opts?: {
    reviewerProvider?: string
    reviewerModel?: string
    matterLinkConfirmed?: boolean
  },
) {
  const payloadHash = await computePayloadHash(candidate)
  const evidenceHash = await computeEvidenceHash(
    candidate.citations.map((c) => ({
      sourceDocumentId: c.sourceDocumentId,
      contentHash: c.contentHash,
    })),
  )
  await t.mutation(internal.v3.gate.recordReviewAttestation, {
    payloadHash,
    evidenceHash,
    verdict: 'approved',
    reviewerProvider: opts?.reviewerProvider ?? 'anthropic',
    reviewerModel: opts?.reviewerModel ?? 'claude-sonnet-4',
    matterLinkConfirmed: opts?.matterLinkConfirmed ?? false,
    notes: 'Clean-room verified against archived record.',
    harnessVersion: candidate.harnessVersion,
  })
}

async function submitVerified(
  t: Harness,
  candidate: V3CandidatePayload,
  params?: {
    today?: string
    now?: number
    matterLinkConfirmed?: boolean
  },
) {
  await attestCandidate(t, candidate, {
    matterLinkConfirmed: params?.matterLinkConfirmed,
  })
  const res = await t.mutation(internal.v3.gate.submitCandidate, {
    candidate,
    today: params?.today ?? TODAY,
    now: params?.now ?? NOW,
  })
  expect(
    res.accepted,
    `Candidate ${candidate.matterKey} rejected: ${res.reasons.join('; ')}`,
  ).toBe(true)
  return res
}

function pad3(n: number): string {
  return String(n).padStart(3, '0')
}

describe('Proof 1 & 2 — State Machine ("Recover the 117"), Rapides Rescue & Video Reconciliation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  test('Proof 1: Recover the 117 (94 expired agendas + 23 undated Ascension committee referrals)', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    // Build archived agenda packet containing 94 distinct dated items across 4 parishes
    const expiredAgendaLines: Array<string> = ['[[Page 1]]']
    for (let i = 1; i <= 94; i += 1) {
      const amount = 100_000 + i * 5_000
      const formatted = `$${amount.toLocaleString('en-US')}`
      expiredAgendaLines.push(
        `Item ${pad3(i)}: Proposed Ordinance AG-2026-${pad3(i)} authorizing ${formatted} for parish road and drainage repairs.`,
      )
    }
    const expiredAgendaDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'ascension-parish',
        url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/agenda-batch-94.pdf',
        title: 'Parish Council Agendas Batch (94 Items)',
        extractedText: expiredAgendaLines.join('\n'),
        docKind: 'agenda',
        now: NOW - 35 * 24 * 60 * 60 * 1000,
      },
    )

    // Archive 23 undated Ascension-style committee referrals
    const referralLines: Array<string> = ['[[Page 1]]']
    for (let i = 1; i <= 23; i += 1) {
      referralLines.push(
        `Referral ${pad3(i)}: Policy Committee referral REF-2026-${pad3(i)} sent to committee without a scheduled final vote date.`,
      )
    }
    const referralDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'ascension-parish',
        url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/committee-referrals-23.pdf',
        title: 'Ascension Committee Referrals (23 Undated Items)',
        extractedText: referralLines.join('\n'),
        docKind: 'minutes',
        now: NOW - 20 * 24 * 60 * 60 * 1000,
      },
    )

    // 1. Publish all 94 dated agendas (initially upcoming on EARLIER_PUBLISHED_DAY)
    const datedMatterKeys: Array<string> = []
    for (let i = 1; i <= 94; i += 1) {
      const amount = 100_000 + i * 5_000
      const formatted = `$${amount.toLocaleString('en-US')}`
      const dayOfMonth = String(((i - 1) % 25) + 1).padStart(2, '0')
      const scheduledDay = `2026-11-${dayOfMonth}`
      const matterKey = `ascension-parish:ag-2026-${pad3(i)}`
      datedMatterKeys.push(matterKey)

      const candidate: V3CandidatePayload = {
        matterKey,
        slug: `ascension-road-drainage-ag-2026-${pad3(i)}`,
        bodySlug: 'ascension-parish',
        jurisdictionSlug: 'ascension-parish',
        category: 'contracts_spending',
        title: `Ascension Council considers ${formatted} drainage item ${pad3(i)}`,
        plainSummary: `Council listed Ordinance AG-2026-${pad3(i)} for ${formatted} in parish road and drainage repairs on the ${scheduledDay} agenda.`,
        proposedState: 'upcoming',
        eventKind: 'hearing_scheduled',
        eventDay: EARLIER_PUBLISHED_DAY,
        scheduledDay,
        anchorType: 'ordinance',
        anchorValue: `AG-2026-${pad3(i)}`,
        sourceBasis: 'official_record',
        citations: [
          {
            id: `cit-ag-${pad3(i)}`,
            sourceDocumentId: expiredAgendaDoc.sourceDocumentId,
            contentHash: expiredAgendaDoc.contentHash,
            quote: `Item ${pad3(i)}: Proposed Ordinance AG-2026-${pad3(i)} authorizing ${formatted} for parish road and drainage repairs.`,
            locator: 'Page 1',
            url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/agenda-batch-94.pdf',
            docKind: 'agenda',
          },
        ],
        visualBlocks: [
          {
            kind: 'money_breakdown',
            title: 'Proposed allocation',
            items: [
              {
                label: `Project ${pad3(i)}`,
                amountUsd: amount,
                amountDisplay: formatted,
                phase: 'proposed',
                citationId: `cit-ag-${pad3(i)}`,
              },
            ],
          },
        ],
        priorityScore: 70,
        priorityRationale: 'Scheduled parish infrastructure agenda item.',
        alertRecommended: false,
        trackerSlugs: ['ascension-drainage'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      }
      await submitVerified(t, candidate, {
        today: EARLIER_PUBLISHED_DAY,
        now: NOW - 35 * 24 * 60 * 60 * 1000,
      })
    }

    // 2. Publish all 23 undated Ascension committee referrals -> in_committee
    const referralMatterKeys: Array<string> = []
    for (let i = 1; i <= 23; i += 1) {
      const matterKey = `ascension-parish:ref-2026-${pad3(i)}`
      referralMatterKeys.push(matterKey)

      const candidate: V3CandidatePayload = {
        matterKey,
        slug: `ascension-committee-referral-${pad3(i)}`,
        bodySlug: 'ascension-parish',
        jurisdictionSlug: 'ascension-parish',
        category: 'other',
        title: `Ascension committee considers referral REF-2026-${pad3(i)}`,
        plainSummary: `Referral REF-2026-${pad3(i)} was sent to committee without a scheduled final vote date.`,
        proposedState: 'in_committee',
        eventKind: 'referred',
        eventDay: '2026-11-15',
        anchorType: 'resolution',
        anchorValue: `REF-2026-${pad3(i)}`,
        sourceBasis: 'official_record',
        citations: [
          {
            id: `cit-ref-${pad3(i)}`,
            sourceDocumentId: referralDoc.sourceDocumentId,
            contentHash: referralDoc.contentHash,
            quote: `Referral ${pad3(i)}: Policy Committee referral REF-2026-${pad3(i)} sent to committee without a scheduled final vote date.`,
            locator: 'Page 1',
            url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/committee-referrals-23.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [],
        priorityScore: 55,
        priorityRationale: 'Active undated committee referral.',
        alertRecommended: false,
        trackerSlugs: ['ascension-committee'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      }
      await submitVerified(t, candidate, {
        today: TODAY,
        now: NOW - 20 * 24 * 60 * 60 * 1000,
      })
    }

    // Verify total seeded = 117 matters (94 upcoming expired + 23 in_committee)
    const initialMatters = await t.run(async (ctx) =>
      ctx.db.query('v3Matters').collect(),
    )
    expect(initialMatters).toHaveLength(117)

    // Verify all 23 undated referrals are in_committee with no scheduledDay and never overdue
    const initialReferrals = initialMatters.filter((m) =>
      m.matterKey.includes(':ref-2026-'),
    )
    expect(initialReferrals).toHaveLength(23)
    for (const ref of initialReferrals) {
      expect(ref.state).toBe('in_committee')
      expect(ref.scheduledDay).toBeUndefined()
      expect(ref.title).not.toMatch(/unverified/i)
    }

    // 3. Run sweepOverdueMatters on TODAY -> all 94 expired agendas enter awaiting_record
    const sweep = await t.mutation(
      internal.v3.watchers.sweepOverdueMatters,
      {
        today: TODAY,
        now: NOW,
        harnessVersion: 'v3.0.0',
      },
    )
    expect(sweep.transitionedToAwaiting).toBe(94)
    // 94 matters across 25 distinct meeting days group into 25 meeting-level hunt_outcome jobs
    expect(sweep.outcomeHuntsEnqueued).toBe(25)

    // Feed must contain 0 expired agendas, 0 awaiting_record, and 0 in_committee
    const feedAfterSweep = await t.query(api.v3.public.listFeed, {
      today: TODAY,
      limit: 50,
    })
    expect(feedAfterSweep).toHaveLength(0)

    // Public listAwaitingResults surfaces awaiting items (up to page cap 50)
    const awaitingPage = await t.query(api.v3.public.listAwaitingResults, {
      limit: 50,
    })
    expect(awaitingPage).toHaveLength(50)

    // Verify DB state: 94 awaiting_record, 23 still untouched in_committee, 25 grouped hunt_outcome jobs covering all 94 matters
    const stateCheckAfterSweep = await t.run(async (ctx) => {
      const matters = await ctx.db.query('v3Matters').collect()
      const huntJobs = await ctx.db
        .query('v3WorkQueue')
        .filter((q) => q.eq(q.field('jobType'), 'hunt_outcome'))
        .collect()
      const coveredMatterKeys = new Set<string>()
      for (const job of huntJobs) {
        const parsed = JSON.parse(job.payloadJson) as { matterKeys?: string[] }
        for (const key of parsed.matterKeys ?? []) {
          coveredMatterKeys.add(key)
        }
      }
      return {
        awaiting: matters.filter((m) => m.state === 'awaiting_record').length,
        inCommittee: matters.filter((m) => m.state === 'in_committee').length,
        huntJobsCount: huntJobs.length,
        coveredMattersCount: coveredMatterKeys.size,
        referralHuntJobs: huntJobs.filter((j) =>
          j.matterKey?.includes(':ref-2026-'),
        ).length,
      }
    })
    expect(stateCheckAfterSweep).toEqual({
      awaiting: 94,
      inCommittee: 23,
      huntJobsCount: 25,
      coveredMattersCount: 94,
      referralHuntJobs: 0,
    })

    // 4. Simulate outcome hunter resolving all 94 agendas:
    //    - 86 verified outcomes from official minutes (>90%)
    //    - 4 deferred outcomes from official minutes
    //    - 4 truly missing records past lag+grace -> record_missing + La. R.S. 44:1 PRR drafts
    const minutesLines: Array<string> = ['[[Page 1]]']
    for (let i = 1; i <= 86; i += 1) {
      const amount = 100_000 + i * 5_000
      const formatted = `$${amount.toLocaleString('en-US')}`
      minutesLines.push(
        `Minutes Item ${pad3(i)}: Ordinance AG-2026-${pad3(i)} adopted 9-2 awarding ${formatted} for parish road and drainage repairs.`,
      )
    }
    for (let i = 87; i <= 90; i += 1) {
      const amount = 100_000 + i * 5_000
      const formatted = `$${amount.toLocaleString('en-US')}`
      minutesLines.push(
        `Minutes Item ${pad3(i)}: Ordinance AG-2026-${pad3(i)} for ${formatted} was deferred by council motion to the next regular session.`,
      )
    }
    const minutesDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'ascension-parish',
        url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/minutes-batch-90.pdf',
        title: 'Ascension Council Official Minutes Batch',
        extractedText: minutesLines.join('\n'),
        docKind: 'minutes',
        now: NOW,
      },
    )

    // Process 86 verified outcomes
    for (let i = 1; i <= 86; i += 1) {
      const amount = 100_000 + i * 5_000
      const formatted = `$${amount.toLocaleString('en-US')}`
      const matterKey = datedMatterKeys[i - 1]
      await submitVerified(t, {
        matterKey,
        slug: `ascension-road-drainage-ag-2026-${pad3(i)}`,
        bodySlug: 'ascension-parish',
        jurisdictionSlug: 'ascension-parish',
        category: 'contracts_spending',
        title: `Ascension Council adopts ${formatted} drainage ordinance ${pad3(i)}`,
        plainSummary: `Official minutes show council adopted Ordinance AG-2026-${pad3(i)} 9-2 awarding ${formatted} for parish road and drainage repairs.`,
        proposedState: 'outcome_verified',
        eventKind: 'adopted',
        eventDay: '2026-12-16',
        anchorType: 'ordinance',
        anchorValue: `AG-2026-${pad3(i)}`,
        sourceBasis: 'official_record',
        citations: [
          {
            id: `cit-min-${pad3(i)}`,
            sourceDocumentId: minutesDoc.sourceDocumentId,
            contentHash: minutesDoc.contentHash,
            quote: `Minutes Item ${pad3(i)}: Ordinance AG-2026-${pad3(i)} adopted 9-2 awarding ${formatted} for parish road and drainage repairs.`,
            locator: 'Page 1',
            url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/minutes-batch-90.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 9,
            no: 2,
            summary: `Adopted 9-2 in official minutes for item ${pad3(i)}.`,
            citationId: `cit-min-${pad3(i)}`,
          },
        ],
        priorityScore: 80,
        priorityRationale: 'Verified outcome from official council minutes.',
        alertRecommended: true,
        trackerSlugs: ['ascension-drainage'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      })
    }

    // Process 4 deferred outcomes
    for (let i = 87; i <= 90; i += 1) {
      const amount = 100_000 + i * 5_000
      const formatted = `$${amount.toLocaleString('en-US')}`
      const matterKey = datedMatterKeys[i - 1]
      await submitVerified(t, {
        matterKey,
        slug: `ascension-road-drainage-ag-2026-${pad3(i)}`,
        bodySlug: 'ascension-parish',
        jurisdictionSlug: 'ascension-parish',
        category: 'contracts_spending',
        title: `Ascension Council defers ${formatted} drainage ordinance ${pad3(i)}`,
        plainSummary: `Official minutes show council deferred Ordinance AG-2026-${pad3(i)} (${formatted}) to the next regular session.`,
        proposedState: 'deferred',
        eventKind: 'deferred',
        eventDay: '2026-12-16',
        anchorType: 'ordinance',
        anchorValue: `AG-2026-${pad3(i)}`,
        sourceBasis: 'official_record',
        citations: [
          {
            id: `cit-def-${pad3(i)}`,
            sourceDocumentId: minutesDoc.sourceDocumentId,
            contentHash: minutesDoc.contentHash,
            quote: `Minutes Item ${pad3(i)}: Ordinance AG-2026-${pad3(i)} for ${formatted} was deferred by council motion to the next regular session.`,
            locator: 'Page 1',
            url: 'https://ascensionparishla.api.civicclerk.com/v1/Meetings/minutes-batch-90.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'deferred',
            summary: 'Deferred by council motion to next session.',
            citationId: `cit-def-${pad3(i)}`,
          },
        ],
        priorityScore: 65,
        priorityRationale: 'Verified deferral from official council minutes.',
        alertRecommended: false,
        trackerSlugs: ['ascension-drainage'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      })
    }

    // Process 4 truly missing records past expected lag + grace -> record_missing + PRR draft
    for (let i = 91; i <= 94; i += 1) {
      const matterKey = datedMatterKeys[i - 1]
      const checkedSources = [
        {
          name: 'Ascension CivicClerk Minutes Portal',
          url: 'https://ascensionparishla.portal.civicclerk.com',
          checkedAt: NOW,
        },
        {
          name: 'Ascension Parish Council Video Archive',
          url: 'https://www.ascensionparish.net/council-videos',
          checkedAt: NOW,
        },
      ]
      await submitVerified(t, {
        matterKey,
        slug: `ascension-road-drainage-ag-2026-${pad3(i)}`,
        bodySlug: 'ascension-parish',
        jurisdictionSlug: 'ascension-parish',
        category: 'contracts_spending',
        title: `Official minutes not yet posted for Ascension item AG-2026-${pad3(i)}`,
        plainSummary: `Public Parish checked official Ascension Parish portals past the expected minutes posting window and found no published vote record yet for AG-2026-${pad3(i)}.`,
        proposedState: 'record_missing',
        eventKind: 'missing_record',
        eventDay: TODAY,
        anchorType: 'ordinance',
        anchorValue: `AG-2026-${pad3(i)}`,
        sourceBasis: 'official_record',
        citations: [],
        visualBlocks: [
          {
            kind: 'missing_record',
            expectedRecord: `Official minutes for Ordinance AG-2026-${pad3(i)}`,
            checkedSources,
            nextCheckDay: '2026-12-25',
            publicRecordsDraftReady: true,
          },
        ],
        checkedSources,
        missingRecordReason:
          'Official minutes were not published on the clerk portal past lag plus grace window.',
        publicRecordsDraft: {
          recipientName: 'Ascension Parish Council Clerk',
          subject: `Louisiana Public Records Request (La. R.S. 44:1) — Minutes for AG-2026-${pad3(i)}`,
          bodyText: `Pursuant to the Louisiana Public Records Law, La. R.S. 44:1 et seq., please provide a copy of the official meeting minutes and roll call vote record for Ordinance AG-2026-${pad3(i)}.`,
        },
        priorityScore: 60,
        priorityRationale: 'Missing official vote record past lag and grace window.',
        alertRecommended: false,
        trackerSlugs: ['ascension-drainage'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      })
    }

    // Verify recovery metrics & invariants
    const recoveryStats = await t.run(async (ctx) => {
      const matters = await ctx.db.query('v3Matters').collect()
      const prrDrafts = await ctx.db.query('v3PublicRecordsDrafts').collect()
      const outcomeEvents = await ctx.db
        .query('v3MatterEvents')
        .filter((q) => q.eq(q.field('eventKind'), 'adopted'))
        .collect()
      const agendaBackedOutcomes = outcomeEvents.filter((e) =>
        e.citations.every((c) => c.docKind === 'agenda' || c.docKind === 'notice'),
      )
      return {
        outcomeVerified: matters.filter((m) => m.state === 'outcome_verified')
          .length,
        deferred: matters.filter((m) => m.state === 'deferred').length,
        recordMissing: matters.filter((m) => m.state === 'record_missing').length,
        awaiting: matters.filter((m) => m.state === 'awaiting_record').length,
        inCommittee: matters.filter((m) => m.state === 'in_committee').length,
        prrDraftCount: prrDrafts.length,
        prrAllCiteLaRs44: prrDrafts.every((d) =>
          d.bodyText.includes('La. R.S. 44:1'),
        ),
        agendaBackedOutcomes: agendaBackedOutcomes.length,
      }
    })

    expect(recoveryStats.outcomeVerified).toBe(86)
    expect(recoveryStats.outcomeVerified / 94).toBeGreaterThan(0.9)
    expect(recoveryStats.deferred).toBe(4)
    expect(recoveryStats.recordMissing).toBe(4)
    expect(recoveryStats.awaiting).toBe(0)
    expect(recoveryStats.inCommittee).toBe(23)
    expect(recoveryStats.prrDraftCount).toBe(4)
    expect(recoveryStats.prrAllCiteLaRs44).toBe(true)
    expect(recoveryStats.agendaBackedOutcomes).toBe(0)

    // Verify public queries reflect exact separation
    const feedFinal = await t.query(api.v3.public.listFeed, {
      today: TODAY,
      limit: 50,
    })
    expect(feedFinal).toHaveLength(50)
    expect(
      feedFinal.every(
        (m) => m.state === 'outcome_verified' || m.state === 'deferred',
      ),
    ).toBe(true)

    const awaitingFinal = await t.query(api.v3.public.listAwaitingResults, {
      limit: 50,
    })
    expect(awaitingFinal).toHaveLength(0)

    const missingFinal = await t.query(api.v3.public.listMissingRecords, {
      limit: 50,
    })
    expect(missingFinal.matters).toHaveLength(4)
    expect(missingFinal.matters.every((m) => m.state === 'record_missing')).toBe(
      true,
    )
  })

  test('Proof 2: Rapides Rescue lights up rapides-parish with dense multi-item packet and all 7 Typed Visual Blocks', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    // Add Alexandria & Pineville municipal bodies inside rapides-parish
    await t.run(async (ctx) => {
      await ctx.db.insert('v3Bodies', {
        slug: 'alexandria-city-council',
        name: 'Alexandria City Council',
        jurisdictionSlug: 'rapides-parish',
        category: 'parish',
        urls: ['https://www.cityofalexandriala.com/city-council'],
        outcomeSources: [
          {
            label: 'Council Minutes',
            url: 'https://www.cityofalexandriala.com/city-council/minutes',
            kind: 'html',
          },
        ],
        checkIntervalHours: 12,
        expectedMinutesLagDays: 14,
        graceDays: 10,
        status: 'active',
      })
      await ctx.db.insert('v3Bodies', {
        slug: 'pineville-city-council',
        name: 'Pineville City Council',
        jurisdictionSlug: 'rapides-parish',
        category: 'parish',
        urls: ['https://www.pineville.net/city-council'],
        outcomeSources: [
          {
            label: 'Pineville Minutes',
            url: 'https://www.pineville.net/minutes',
            kind: 'html',
          },
        ],
        checkIntervalHours: 12,
        expectedMinutesLagDays: 14,
        graceDays: 10,
        status: 'active',
      })
    })

    // Dense multi-item Rapides Police Jury packet
    const rapidesPacketText = [
      '[[Page 1]]',
      'RAPIDES PARISH POLICE JURY — SPECIAL SESSION MINUTES — NOVEMBER 30, 2026',
      'Project 3540 Downs Lane Paving Fabric Change Order 1: increase of $67,252.00, new total cost of project is $473,824.50, and authorize the President to sign all necessary documents. On vote 7-2 the motion carried.',
      '[[Page 2]]',
      'Condemnation Decision 2024-05 (Pineville): The structure at 6312 Shreveport Highway in Pineville is ordered removed within ninety (90) days from the date of notification.',
      '[[Page 3]]',
      'FINANCE COMMITTEE — PROPOSED FY 2027 BUDGET PUBLIC HEARING',
      'Motion to open a Public Hearing for the proposed FY 2027 budget scheduled for December 21, 2026 at 3:00 p.m. at the Rapides Parish Courthouse, 701 Murray Street, Alexandria.',
      '[[Page 4]]',
      'CAPITAL OUTLAY RESOLUTION FP&C 50-J40-26-03 — TRINITY CHURCH ROAD',
      'The RPPJ shall be responsible for any cost exceeding funding as secured from the Louisiana Capital Outlay program for this project affecting Ward 9 and Pineville school traffic.',
    ].join('\n')

    const alexandriaText = [
      '[[Page 1]]',
      'ALEXANDRIA CITY COUNCIL REGULAR MEETING MINUTES — DECEMBER 15, 2026',
      'Ordinance 188-2026 adopted 6-1 adjusting the residential sewer base charge from $21.00 to $26.50 effective February 1, 2027 for City of Alexandria utility customers.',
    ].join('\n')

    const archivedPacket = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'rapides-parish',
        url: 'https://rppj.com/wp-content/uploads/2026/12/Nov-30-Special-Jury-Minutes.pdf',
        title: 'Rapides Police Jury Multi-Item Minutes Packet',
        extractedText: rapidesPacketText,
        docKind: 'minutes',
        meetingDay: '2026-11-30',
        now: NOW,
      },
    )
    const archivedAlexandria = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'alexandria-city-council',
        url: 'https://www.cityofalexandriala.com/records/minutes-2026-12-15.pdf',
        title: 'Alexandria City Council Minutes Dec 15 2026',
        extractedText: alexandriaText,
        docKind: 'minutes',
        meetingDay: '2026-12-15',
        now: NOW,
      },
    )

    // Claim queued ingest_doc jobs via V3 queue + heartbeat leases
    const claimedJobs = await t.mutation(internal.v3.queue.claimLease, {
      leaseOwner: 'dell-agent-rapides-1',
      limit: 5,
      leaseMs: 60_000,
      now: NOW,
    })
    expect(claimedJobs).toHaveLength(2)

    for (const job of claimedJobs) {
      const hb = await t.mutation(internal.v3.queue.heartbeatLease, {
        jobId: job.jobId,
        leaseToken: job.leaseToken,
        leaseMs: 60_000,
        now: NOW + 10_000,
      })
      expect(hb.ok).toBe(true)
    }

    // Matter 1 (Rapides Police Jury): Downs Lane change order (money_breakdown, vote_breakdown, decision_timeline, impact_map)
    await submitVerified(t, {
      matterKey: 'rapides-parish:project-3540-downs-lane',
      slug: 'rapides-downs-lane-change-order-3540',
      bodySlug: 'rapides-parish',
      jurisdictionSlug: 'rapides-parish',
      category: 'contracts_spending',
      title: 'Rapides Police Jury approves $67,252 Downs Lane road change order',
      plainSummary:
        'The jury voted 7-2 to approve a $67,252.00 change order for paving fabric on Downs Lane, bringing total Project 3540 cost to $473,824.50.',
      proposedState: 'outcome_verified',
      eventKind: 'adopted',
      eventDay: '2026-11-30',
      anchorType: 'contract_id',
      anchorValue: 'Project 3540',
      sourceBasis: 'official_record',
      citations: [
        {
          id: 'cit-downs',
          sourceDocumentId: archivedPacket.sourceDocumentId,
          contentHash: archivedPacket.contentHash,
          quote:
            'Project 3540 Downs Lane Paving Fabric Change Order 1: increase of $67,252.00, new total cost of project is $473,824.50, and authorize the President to sign all necessary documents. On vote 7-2 the motion carried.',
          locator: 'Page 1',
          url: 'https://rppj.com/wp-content/uploads/2026/12/Nov-30-Special-Jury-Minutes.pdf',
          docKind: 'minutes',
        },
        {
          id: 'cit-trinity',
          sourceDocumentId: archivedPacket.sourceDocumentId,
          contentHash: archivedPacket.contentHash,
          quote:
            'The RPPJ shall be responsible for any cost exceeding funding as secured from the Louisiana Capital Outlay program for this project affecting Ward 9 and Pineville school traffic.',
          locator: 'Page 4',
          url: 'https://rppj.com/wp-content/uploads/2026/12/Nov-30-Special-Jury-Minutes.pdf',
          docKind: 'minutes',
        },
      ],
      visualBlocks: [
        {
          kind: 'money_breakdown',
          title: 'Downs Lane paving cost',
          items: [
            {
              label: 'Change Order 1 increase',
              amountUsd: 67_252,
              amountDisplay: '$67,252.00',
              phase: 'awarded',
              citationId: 'cit-downs',
            },
            {
              label: 'Revised total project cost',
              amountUsd: 473_824.5,
              amountDisplay: '$473,824.50',
              phase: 'awarded',
              citationId: 'cit-downs',
            },
          ],
        },
        {
          kind: 'vote_breakdown',
          outcome: 'passed',
          yes: 7,
          no: 2,
          summary: 'Passed 7-2 in special session on November 30, 2026.',
          citationId: 'cit-downs',
        },
        {
          kind: 'decision_timeline',
          steps: [
            {
              date: '2026-11-30',
              label: 'Special session change order approved 7-2',
              status: 'completed',
              citationId: 'cit-downs',
            },
          ],
        },
        {
          kind: 'impact_map',
          title: 'Affected Rapides corridors',
          areas: [
            {
              label: 'Downs Lane & Ward 9 / Pineville school corridor',
              jurisdictionSlug: 'rapides-parish',
              detail: 'Road paving and shoulder upgrades.',
            },
          ],
          citationId: 'cit-trinity',
        },
      ],
      priorityScore: 86,
      priorityRationale: 'Approved parish road contract increase in Rapides Parish.',
      alertRecommended: true,
      trackerSlugs: ['rapides-roads'],
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'deepseek',
      harnessVersion: 'v3.0.0',
    })

    // Matter 2 (Rapides Police Jury): Upcoming FY 2027 Budget Hearing (action_window)
    await submitVerified(t, {
      matterKey: 'rapides-parish:fy2027-budget-hearing',
      slug: 'rapides-fy2027-budget-public-hearing',
      bodySlug: 'rapides-parish',
      jurisdictionSlug: 'rapides-parish',
      category: 'taxes_fees',
      title: 'Rapides Police Jury sets December 21 public hearing on FY 2027 budget',
      plainSummary:
        'Residents can weigh in on the proposed FY 2027 Rapides Parish budget at a public hearing on December 21, 2026 at 3:00 p.m. in Alexandria.',
      proposedState: 'upcoming',
      eventKind: 'hearing_scheduled',
      eventDay: '2026-11-30',
      scheduledDay: '2026-12-21',
      anchorType: 'none',
      sourceBasis: 'official_record',
      citations: [
        {
          id: 'cit-budget',
          sourceDocumentId: archivedPacket.sourceDocumentId,
          contentHash: archivedPacket.contentHash,
          quote:
            'Motion to open a Public Hearing for the proposed FY 2027 budget scheduled for December 21, 2026 at 3:00 p.m. at the Rapides Parish Courthouse, 701 Murray Street, Alexandria.',
          locator: 'Page 3',
          url: 'https://rppj.com/wp-content/uploads/2026/12/Nov-30-Special-Jury-Minutes.pdf',
          docKind: 'minutes',
        },
      ],
      visualBlocks: [
        {
          kind: 'action_window',
          actionLabel: 'Speak at FY 2027 budget public hearing',
          deadlineDay: '2026-12-21',
          timeDisplay: '3:00 p.m.',
          location: 'Rapides Parish Courthouse, 701 Murray Street, Alexandria',
          howToParticipate:
            'Attend in person and sign up for public comment before the hearing opens.',
          citationId: 'cit-budget',
        },
      ],
      priorityScore: 88,
      priorityRationale: 'Parish-wide budget public hearing within 3 days.',
      alertRecommended: true,
      trackerSlugs: ['rapides-budget-2027'],
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'deepseek',
      harnessVersion: 'v3.0.0',
    })

    // Matter 3 (Alexandria City Council): Sewer base rate change (before_after)
    await submitVerified(t, {
      matterKey: 'alexandria-city-council:ord-188-2026',
      slug: 'alexandria-sewer-base-rate-ord-188-2026',
      bodySlug: 'alexandria-city-council',
      jurisdictionSlug: 'rapides-parish',
      category: 'utilities',
      title: 'Alexandria Council raises monthly sewer base charge from $21.00 to $26.50',
      plainSummary:
        'Alexandria council members voted 6-1 to adopt Ordinance 188-2026, raising the residential sewer base charge from $21.00 to $26.50 starting February 1, 2027.',
      proposedState: 'outcome_verified',
      eventKind: 'adopted',
      eventDay: '2026-12-15',
      anchorType: 'ordinance',
      anchorValue: '188-2026',
      sourceBasis: 'official_record',
      citations: [
        {
          id: 'cit-alex',
          sourceDocumentId: archivedAlexandria.sourceDocumentId,
          contentHash: archivedAlexandria.contentHash,
          quote:
            'Ordinance 188-2026 adopted 6-1 adjusting the residential sewer base charge from $21.00 to $26.50 effective February 1, 2027 for City of Alexandria utility customers.',
          locator: 'Page 1',
          url: 'https://www.cityofalexandriala.com/records/minutes-2026-12-15.pdf',
          docKind: 'minutes',
        },
      ],
      visualBlocks: [
        {
          kind: 'before_after',
          title: 'Monthly sewer base charge',
          metricLabel: 'Residential base charge',
          beforeDisplay: '$21.00',
          beforeValue: 21,
          afterDisplay: '$26.50',
          afterValue: 26.5,
          deltaDisplay: '+$5.50/month',
          unit: 'USD/month',
          citationId: 'cit-alex',
        },
      ],
      priorityScore: 91,
      priorityRationale: 'Direct utility rate change affecting Alexandria residents.',
      alertRecommended: true,
      trackerSlugs: ['rapides-utilities'],
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'deepseek',
      harnessVersion: 'v3.0.0',
    })

    // Matter 4 (Pineville City Council): Missing minutes record (missing_record)
    await submitVerified(t, {
      matterKey: 'pineville-city-council:nov-2026-zoning-minutes',
      slug: 'pineville-nov-2026-zoning-minutes-missing',
      bodySlug: 'pineville-city-council',
      jurisdictionSlug: 'rapides-parish',
      category: 'industry_land',
      title: 'Pineville Council minutes for November zoning vote not yet published',
      plainSummary:
        'Public Parish checked Pineville official meeting listings past the expected posting window and found no published minutes for the November zoning hearing.',
      proposedState: 'record_missing',
      eventKind: 'missing_record',
      eventDay: TODAY,
      anchorType: 'none',
      sourceBasis: 'official_record',
      citations: [],
      visualBlocks: [
        {
          kind: 'missing_record',
          expectedRecord: 'Pineville City Council November 2026 Minutes',
          checkedSources: [
            {
              name: 'Pineville City Council Minutes Page',
              url: 'https://www.pineville.net/minutes',
              checkedAt: NOW,
            },
          ],
          nextCheckDay: '2026-12-25',
          publicRecordsDraftReady: true,
        },
      ],
      checkedSources: [
        {
          name: 'Pineville City Council Minutes Page',
          url: 'https://www.pineville.net/minutes',
          checkedAt: NOW,
        },
      ],
      publicRecordsDraft: {
        recipientName: 'Pineville City Clerk',
        subject: 'Louisiana Public Records Request (La. R.S. 44:1) — November 2026 Council Minutes',
        bodyText:
          'Pursuant to La. R.S. 44:1, please provide the official minutes of the November 2026 Pineville City Council zoning vote.',
      },
      priorityScore: 60,
      priorityRationale: 'Missing Pineville official minutes past expected lag.',
      alertRecommended: false,
      trackerSlugs: ['rapides-zoning'],
      writerModel: 'deepseek/deepseek-v4-flash',
      writerProvider: 'deepseek',
      harnessVersion: 'v3.0.0',
    })

    // Complete claimed queue jobs
    for (const job of claimedJobs) {
      const done = await t.mutation(internal.v3.queue.completeJob, {
        jobId: job.jobId,
        leaseToken: job.leaseToken,
        now: NOW + 20_000,
      })
      expect(done.ok).toBe(true)
    }

    // Verify Rapides Parish lights up in listFeed with upcoming hearing boosted >= 90
    const rapidesFeed = await t.query(api.v3.public.listFeed, {
      today: TODAY,
      jurisdictionSlug: 'rapides-parish',
    })
    expect(rapidesFeed).toHaveLength(3)
    expect(rapidesFeed.map((m) => m.slug)).toEqual(
      expect.arrayContaining([
        'rapides-downs-lane-change-order-3540',
        'rapides-fy2027-budget-public-hearing',
        'alexandria-sewer-base-rate-ord-188-2026',
      ]),
    )
    const hearingFeedItem = rapidesFeed.find(
      (m) => m.slug === 'rapides-fy2027-budget-public-hearing',
    )
    expect(hearingFeedItem?.effectiveRankScore).toBeGreaterThanOrEqual(90)

    // Verify Pineville missing record surfaces in listMissingRecords
    const rapidesMissing = await t.query(api.v3.public.listMissingRecords, {
      jurisdictionSlug: 'rapides-parish',
    })
    expect(rapidesMissing.matters.map((m) => m.slug)).toEqual([
      'pineville-nov-2026-zoning-minutes-missing',
    ])

    // Verify ALL 7 Typed Visual Block kinds exist across Rapides events
    const observedBlockKinds = new Set<V3VisualBlock['kind']>()
    for (const slug of [
      'rapides-downs-lane-change-order-3540',
      'rapides-fy2027-budget-public-hearing',
      'alexandria-sewer-base-rate-ord-188-2026',
      'pineville-nov-2026-zoning-minutes-missing',
    ]) {
      const detail = await t.query(api.v3.public.getMatterBySlug, { slug })
      expect(detail).not.toBeNull()
      for (const evt of detail?.events ?? []) {
        for (const block of evt.visualBlocks) {
          observedBlockKinds.add(block.kind)
        }
      }
    }
    expect([...observedBlockKinds].sort()).toEqual([
      'action_window',
      'before_after',
      'decision_timeline',
      'impact_map',
      'missing_record',
      'money_breakdown',
      'vote_breakdown',
    ])
  })

  test('Proof 2: Video-to-minutes reconciliation records v3Corrections (7-2 -> 6-3) while preserving history', async () => {
    const t = setup()
    await t.mutation(internal.v3.watchers.seedBodiesFromRegistry, {})

    const videoTranscript = [
      '[[Section 00:30:42]]',
      'President: Calling the vote on Ordinance RPPJ-2026-19 awarding $920,000 for Rapides bridge repairs. The tally appears to be 7 yeas and 2 nays, motion carries.',
    ].join('\n')

    const officialMinutes = [
      '[[Page 4]]',
      'Ordinance RPPJ-2026-19 awarding $920,000 for Rapides bridge repairs was adopted by a final clerk roll call vote of 6-3.',
    ].join('\n')

    const videoDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'rapides-parish',
        url: 'https://rppj.com/videos/2026-12-14-meeting.vtt',
        title: 'Rapides Police Jury Dec 14 Video Transcript',
        extractedText: videoTranscript,
        docKind: 'video_transcript',
        meetingDay: '2026-12-14',
        now: NOW - 2 * 24 * 60 * 60 * 1000,
      },
    )

    const minutesDoc = await t.mutation(
      internal.v3.watchers.archiveDiscoveredDocument,
      {
        bodySlug: 'rapides-parish',
        url: 'https://rppj.com/minutes/2026-12-14-official-minutes.pdf',
        title: 'Rapides Police Jury Dec 14 Official Minutes',
        extractedText: officialMinutes,
        docKind: 'minutes',
        meetingDay: '2026-12-14',
        now: NOW,
      },
    )

    // Step 1: Publish preliminary meeting_video vote outcome (7-2)
    const videoRes = await submitVerified(
      t,
      {
        matterKey: 'rapides-parish:ord-rppj-2026-19',
        slug: 'rapides-bridge-repairs-rppj-2026-19',
        bodySlug: 'rapides-parish',
        jurisdictionSlug: 'rapides-parish',
        category: 'contracts_spending',
        title: 'Rapides Police Jury approves $920,000 bridge repair ordinance (7-2 per video)',
        plainSummary:
          'Meeting video shows the jury approving Ordinance RPPJ-2026-19 for $920,000 in bridge repairs by a 7-2 tally.',
        proposedState: 'outcome_verified',
        eventKind: 'adopted',
        eventDay: '2026-12-14',
        anchorType: 'ordinance',
        anchorValue: 'RPPJ-2026-19',
        sourceBasis: 'meeting_video',
        citations: [
          {
            id: 'cit-vid-1',
            sourceDocumentId: videoDoc.sourceDocumentId,
            contentHash: videoDoc.contentHash,
            quote:
              'President: Calling the vote on Ordinance RPPJ-2026-19 awarding $920,000 for Rapides bridge repairs. The tally appears to be 7 yeas and 2 nays, motion carries.',
            locator: 'Section 00:30:42',
            url: 'https://rppj.com/videos/2026-12-14-meeting.vtt',
            docKind: 'video_transcript',
            timestampSec: 1842,
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 7,
            no: 2,
            summary: 'Preliminary 7-2 tally from meeting video.',
            citationId: 'cit-vid-1',
          },
        ],
        priorityScore: 82,
        priorityRationale: 'Bridge repair ordinance approved on meeting video.',
        alertRecommended: true,
        trackerSlugs: ['rapides-roads'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      },
      { now: NOW - 2 * 24 * 60 * 60 * 1000 },
    )
    expect(videoRes.accepted).toBe(true)
    const videoEventId: Id<'v3MatterEvents'> = videoRes.accepted
      ? videoRes.eventId
      : ('' as Id<'v3MatterEvents'>)

    // Step 2: Publish official minutes with corrected 6-3 roll call tally
    const minutesRes = await submitVerified(
      t,
      {
        matterKey: 'rapides-parish:ord-rppj-2026-19',
        slug: 'rapides-bridge-repairs-rppj-2026-19',
        bodySlug: 'rapides-parish',
        jurisdictionSlug: 'rapides-parish',
        category: 'contracts_spending',
        title: 'Rapides Police Jury approves $920,000 bridge repair ordinance (6-3 official minutes)',
        plainSummary:
          'Official clerk minutes confirm Ordinance RPPJ-2026-19 awarding $920,000 for Rapides bridge repairs passed on a 6-3 roll call vote.',
        proposedState: 'outcome_verified',
        eventKind: 'adopted',
        eventDay: '2026-12-14',
        anchorType: 'ordinance',
        anchorValue: 'RPPJ-2026-19',
        sourceBasis: 'official_record',
        citations: [
          {
            id: 'cit-min-1',
            sourceDocumentId: minutesDoc.sourceDocumentId,
            contentHash: minutesDoc.contentHash,
            quote:
              'Ordinance RPPJ-2026-19 awarding $920,000 for Rapides bridge repairs was adopted by a final clerk roll call vote of 6-3.',
            locator: 'Page 4',
            url: 'https://rppj.com/minutes/2026-12-14-official-minutes.pdf',
            docKind: 'minutes',
          },
        ],
        visualBlocks: [
          {
            kind: 'vote_breakdown',
            outcome: 'passed',
            yes: 6,
            no: 3,
            summary: 'Official clerk roll call tally: 6-3.',
            citationId: 'cit-min-1',
          },
        ],
        priorityScore: 84,
        priorityRationale: 'Official clerk minutes reconcile earlier video tally.',
        alertRecommended: false,
        trackerSlugs: ['rapides-roads'],
        writerModel: 'deepseek/deepseek-v4-flash',
        writerProvider: 'deepseek',
        harnessVersion: 'v3.0.0',
      },
      { now: NOW },
    )

    expect(minutesRes.accepted).toBe(true)
    if (!minutesRes.accepted) return
    expect(minutesRes.correctionId).toBeDefined()

    // Verify full history & automatic video_to_minutes correction record
    const detail = await t.query(api.v3.public.getMatterBySlug, {
      slug: 'rapides-bridge-repairs-rppj-2026-19',
    })
    expect(detail).not.toBeNull()
    expect(detail?.matter.sourceBasis).toBe('official_record')
    expect(detail?.events).toHaveLength(2)

    // Original video event remains intact in history
    expect(detail?.events[0]._id).toBe(videoEventId)
    expect(detail?.events[0].sourceBasis).toBe('meeting_video')
    expect(detail?.events[0].visualBlocks[0]).toMatchObject({
      kind: 'vote_breakdown',
      yes: 7,
      no: 2,
    })

    // Official minutes event links back to replaced video event
    expect(detail?.events[1]._id).toBe(minutesRes.eventId)
    expect(detail?.events[1].sourceBasis).toBe('official_record')
    expect(detail?.events[1].replacesEventId).toBe(videoEventId)
    expect(detail?.events[1].visualBlocks[0]).toMatchObject({
      kind: 'vote_breakdown',
      yes: 6,
      no: 3,
    })

    // v3Corrections entry automatically created with kind = 'video_to_minutes'
    expect(detail?.corrections).toHaveLength(1)
    expect(detail?.corrections[0]).toMatchObject({
      kind: 'video_to_minutes',
      previousEventId: videoEventId,
      newEventId: minutesRes.eventId,
    })
  })
})
