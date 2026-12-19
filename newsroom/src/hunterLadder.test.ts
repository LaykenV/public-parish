// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { ConvexNewsroomClient } from './convexClient.js'
import { computeContentHash } from './hash.js'
import type { ModelRunner, StructuredModelRequest } from './models/provider.js'
import type {
  ExistingMatter,
  ProviderFamily,
  V3CandidatePayload,
} from './types.js'
import {
  createFirecrawlOutcomeSourceFetcher,
  runOutcomeHunterLadder,
  toChicagoIsoDay,
} from './workflows/hunterLadder.js'
import type { OutcomeSourceFetcher } from './workflows/hunterLadder.js'

function mockRunner(
  provider: string,
  model: string,
  providerFamily: ProviderFamily,
  fn: (prompt: string) => unknown,
): ModelRunner {
  return {
    provider,
    model,
    providerFamily,
    async runStructured<T>(req: StructuredModelRequest) {
      const data = fn(req.userPrompt) as T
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

function makeAwaitingMatter(): ExistingMatter {
  return {
    matterId: 'mat_100',
    matterKey: 'lafayette-parish-council:ord-2026-42',
    slug: 'lafayette-water-rate-ord-2026-42',
    bodySlug: 'lafayette-parish-council',
    bodyName: 'Lafayette Parish Council',
    custodianName: 'Clerk of Council, Lafayette Parish',
    jurisdictionSlug: 'lafayette-parish',
    category: 'utilities',
    title: 'Ordinance 2026-42: Water and Sewer Rate Increase',
    plainSummary:
      'Proposed 12% water rate increase scheduled for May 12, 2026.',
    state: 'awaiting_record',
    anchorType: 'ordinance',
    anchorValue: 'Ordinance 2026-42',
    scheduledDay: '2026-05-12',
    latestEventDay: '2026-05-05',
    sourceBasis: 'official_record',
    priorityScore: 88,
    checkedSources: [],
    trackerSlugs: ['lafayette-utilities'],
    expectedMinutesLagDays: 14,
    graceDays: 7,
    outcomeSources: [
      {
        label: 'Lafayette Parish Minutes Portal',
        url: 'https://lafayette.example.gov/minutes',
        kind: 'minutes',
      },
    ],
    videoSources: [
      {
        label: 'Lafayette Parish YouTube Stream',
        url: 'https://youtube.example.com/watch?v=lafayette-2026-05-12',
        kind: 'video',
      },
    ],
  }
}

describe('4-step active outcome hunter ladder', () => {
  it('Step 2: resolves outcome via newly polled "Approve minutes of May 12, 2026" attachment using fetchOfficialUrl', async () => {
    const matter = makeAwaitingMatter()
    const minutesText =
      'Item 2: Approve minutes of May 12, 2026 regular meeting. Attachment A: Ordinance 2026-42 (Water and Sewer Rate Increase) was ADOPTED by a vote of 4 yeas, 1 nay.'
    const minutesHash = computeContentHash(minutesText)

    const sourceFetcher: OutcomeSourceFetcher = {
      async pollOutcomeSource() {
        return [
          {
            title: 'May 26, 2026 Council Packet (with May 12 Minutes)',
            url: 'https://lafayette.example.gov/minutes/2026-05-26-packet.pdf',
            docKind: 'minutes',
            publishedDay: '2026-05-26',
            fetchMethod: 'official_link',
          },
        ]
      },
    }

    const bulkRunner = mockRunner(
      'deepseek',
      'deepseek/deepseek-v4-flash',
      'deepseek',
      prompt => JSON.parse(prompt).links ? { indices: [0], complete: true } : ({
        found: true,
        matchedApprovalMinutes: true,
        candidate: {
          matterKey: matter.matterKey,
          slug: matter.slug,
          bodySlug: matter.bodySlug,
          jurisdictionSlug: matter.jurisdictionSlug,
          category: matter.category,
          title: 'Lafayette Council adopts 12% water rate ordinance',
          plainSummary: 'Ordinance 2026-42 passed 4-1 in the May 12 minutes.',
          proposedState: 'outcome_verified',
          eventKind: 'adopted',
          eventDay: '2026-05-12',
          scheduledDay: '2026-05-12',
          anchorType: 'ordinance',
          anchorValue: 'Ordinance 2026-42',
          sourceBasis: 'official_record',
          citations: [
            {
              id: 'c1',
              sourceDocumentId: 'doc_minutes_new',
              contentHash: minutesHash,
              quote:
                'Ordinance 2026-42 (Water and Sewer Rate Increase) was ADOPTED by a vote of 4 yeas, 1 nay.',
              locator: 'Attachment A',
              url: 'https://lafayette.example.gov/minutes/2026-05-26-packet.pdf',
              docKind: 'minutes',
            },
          ],
          visualBlocks: [
            {
              kind: 'vote_breakdown',
              outcome: 'passed',
              yes: 4,
              no: 1,
              summary: 'Passed 4-1.',
              citationId: 'c1',
            },
          ],
          priorityScore: 90,
          priorityRationale: 'Direct utility bill increase.',
          alertRecommended: true,
          trackerSlugs: matter.trackerSlugs,
        },
      }),
    )

    const frontierRunner = mockRunner(
      'anthropic',
      'claude-code',
      'anthropic',
      () => {
        throw new Error('Frontier Step 3 should not run when Step 2 resolves!')
      },
    )

    const reviewer = mockRunner(
      'meta',
      'meta/muse-ember-1.1',
      'meta',
      () => ({
        verdict: 'approved',
        matterLinkConfirmed: true,
        notes: 'Verified minutes approval attachment.',
        issues: [],
      }),
    )

    const fetchOfficialUrlSpy = vi.fn(async () => ({
      sourceDocumentId: 'doc_minutes_new',
      contentHash: minutesHash,
      changed: true,
    }))
    const archiveDocSpy = vi.fn(async () => {
      throw new Error('Should prefer fetchOfficialUrl over archiveDoc!')
    })
    const submitSpy = vi.fn(async () => ({
      outcome: 'accepted' as const,
      matterId: matter.matterId,
      eventId: 'evt_min_1',
      reasons: [],
    }))

    const result = await runOutcomeHunterLadder(
      {
        matterKey: matter.matterKey,
        matter,
        now: new Date('2026-05-27T12:00:00Z'),
        jobId: 'job_step2',
        leaseToken: 'lease_step2',
      },
      {
        writerClient: {
          listMatters: async () => ({ matters: [matter] }),
          fetchOfficialUrl: fetchOfficialUrlSpy,
          getDoc: async () => ({
            document: {
              sourceDocumentId: 'doc_minutes_new',
              bodySlug: matter.bodySlug,
              docKind: 'minutes',
              sourceBasis: 'official_record',
              title: 'May 26, 2026 Council Packet (with May 12 Minutes)',
              url: 'https://lafayette.example.gov/minutes/2026-05-26-packet.pdf',
              fetchedAt: Date.now(),
              contentHash: minutesHash,
              extractedText: minutesText,
            },
          }),
          archiveDoc: archiveDocSpy,
          submitCandidate: submitSpy,
        },
        reviewerClient: {
          attest: async () => ({ attestationId: 'att_step2' }),
        },
        sourceFetcher,
        bulkRunner,
        frontierRunner,
        reviewers: [reviewer],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(fetchOfficialUrlSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        bodySlug: matter.bodySlug,
        url: 'https://lafayette.example.gov/minutes/2026-05-26-packet.pdf',
        docKind: 'minutes',
      }),
    )
    expect(archiveDocSpy).not.toHaveBeenCalled()
    expect(result.resolutionStep).toBe(2)
    expect(result.outcome).toBe('resolved_minutes')
    expect(result.disposition).toEqual({
      outcome: 'published',
      submittedCount: 1,
      rejectedCount: 0,
    })
    expect(submitSpy).toHaveBeenCalledTimes(1)
  })

  it('does NOT mark a matter resolved when submitCandidate returns outcome=rejected', async () => {
    const matter = makeAwaitingMatter()
    const minutesText =
      'Item 2: Approve minutes of May 12, 2026. Ordinance 2026-42 adopted 4-1.'
    const minutesHash = computeContentHash(minutesText)

    const result = await runOutcomeHunterLadder(
      {
        matterKey: matter.matterKey,
        matter,
        now: new Date('2026-05-27T12:00:00Z'),
        jobId: 'job_gate_rej',
        leaseToken: 'lease_gate_rej',
      },
      {
        writerClient: {
          listMatters: async () => ({ matters: [matter] }),
          archiveDoc: async (req) => ({
            sourceDocumentId: 'doc_minutes_rej',
            contentHash: computeContentHash(req.extractedText),
            changed: true,
          }),
          submitCandidate: async () => ({
            outcome: 'rejected',
            accepted: false,
            reasons: ['Quote does not match locator segment'],
          }),
        },
        reviewerClient: {
          attest: async () => ({ attestationId: 'att_ok' }),
        },
        sourceFetcher: {
          async pollOutcomeSource() {
            return [
              {
                title: 'May 2026 Minutes',
                url: 'https://lafayette.example.gov/minutes/2026-05.pdf',
                docKind: 'minutes',
                text: minutesText,
              },
            ]
          },
        },
        bulkRunner: mockRunner(
          'deepseek',
          'deepseek/deepseek-v4-flash',
          'deepseek',
          () => ({
            found: true,
            candidate: {
              matterKey: matter.matterKey,
              slug: matter.slug,
              bodySlug: matter.bodySlug,
              jurisdictionSlug: matter.jurisdictionSlug,
              category: matter.category,
              title: 'Lafayette Council adopts Ordinance 2026-42',
              plainSummary: 'Ordinance 2026-42 adopted 4-1.',
              proposedState: 'outcome_verified',
              eventKind: 'adopted',
              eventDay: '2026-05-12',
              scheduledDay: '2026-05-12',
              anchorType: 'ordinance',
              anchorValue: 'Ordinance 2026-42',
              sourceBasis: 'official_record',
              citations: [
                {
                  id: 'c1',
                  sourceDocumentId: 'doc_minutes_rej',
                  contentHash: minutesHash,
                  quote: 'Ordinance 2026-42 adopted 4-1.',
                  locator: 'Page 1',
                  url: 'https://lafayette.example.gov/minutes/2026-05.pdf',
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
                  citationId: 'c1',
                },
              ],
              priorityScore: 90,
              priorityRationale: 'Rate hike adopted.',
              alertRecommended: true,
              trackerSlugs: matter.trackerSlugs,
            },
          }),
        ),
        frontierRunner: mockRunner('anthropic', 'claude-code', 'anthropic', () => ({
          found: false,
        })),
        reviewers: [
          mockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
            verdict: 'approved',
            matterLinkConfirmed: true,
            notes: 'ok',
            issues: [],
          })),
        ],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(result.outcome).toBe('gate_rejected')
    expect(result.outcome).not.toBe('resolved_minutes')
    expect(result.disposition).toEqual({
      outcome: 'rejected',
      reasons: ['Quote does not match locator segment'],
      submittedCount: 0,
      rejectedCount: 1,
    })
  })

  it('Step 3: resolves outcome via timestamped meeting video transcript with standalone [[Section 00:14:22]] marker', async () => {
    const matter = makeAwaitingMatter()
    const vttContent = [
      'WEBVTT',
      '',
      '00:14:22.000 --> 00:14:30.000',
      'Clerk: Motion carries 4 to 1 to adopt Ordinance 2026-42 raising water rates.',
    ].join('\n')

    const archivedHashes = new Map<string, string>()

    const sourceFetcher: OutcomeSourceFetcher = {
      async pollOutcomeSource() {
        return []
      },
      async fetchVideoTranscript(url) {
        return {
          title: 'Lafayette Council Meeting Video — May 12, 2026',
          url,
          publishedDay: '2026-05-12',
          format: 'vtt',
          rawContent: vttContent,
        }
      },
    }

    const bulkRunner = mockRunner(
      'deepseek',
      'deepseek/deepseek-v4-flash',
      'deepseek',
      () => ({ found: false }),
    )

    const frontierRunner = mockRunner(
      'anthropic',
      'claude-code',
      'anthropic',
      (prompt) => {
        const parsed = JSON.parse(prompt) as {
          documents: Array<{
            sourceDocumentId: string
            contentHash: string
            url: string
          }>
        }
        const videoDoc = parsed.documents[0]
        return {
          found: true,
          candidate: {
            matterKey: matter.matterKey,
            slug: matter.slug,
            bodySlug: matter.bodySlug,
            jurisdictionSlug: matter.jurisdictionSlug,
            category: matter.category,
            title: 'Lafayette Council adopts Ordinance 2026-42 in meeting video',
            plainSummary:
              'Meeting video shows the council voting 4-1 to adopt Ordinance 2026-42.',
            proposedState: 'outcome_verified',
            eventKind: 'adopted',
            eventDay: '2026-05-12',
            scheduledDay: '2026-05-12',
            anchorType: 'ordinance',
            anchorValue: 'Ordinance 2026-42',
            sourceBasis: 'meeting_video',
            citations: [
              {
                id: 'v1',
                sourceDocumentId: videoDoc.sourceDocumentId,
                contentHash: videoDoc.contentHash,
                quote:
                  'Clerk: Motion carries 4 to 1 to adopt Ordinance 2026-42 raising water rates.',
                locator: 'Section 00:14:22',
                url: videoDoc.url,
                docKind: 'video_transcript',
                timestampSec: 862,
              },
            ],
            visualBlocks: [
              {
                kind: 'vote_breakdown',
                outcome: 'passed',
                yes: 4,
                no: 1,
                summary: 'Adopted 4-1 per meeting video recording.',
                citationId: 'v1',
              },
            ],
            priorityScore: 89,
            priorityRationale:
              'Verified from meeting video while awaiting written minutes.',
            alertRecommended: true,
            trackerSlugs: matter.trackerSlugs,
          },
        }
      },
    )

    const reviewer = mockRunner(
      'meta',
      'meta/muse-ember-1.1',
      'meta',
      () => ({
        verdict: 'approved',
        matterLinkConfirmed: true,
        notes: 'Timestamped video transcript verified.',
        issues: [],
      }),
    )

    let submittedCandidate: V3CandidatePayload | undefined
    const result = await runOutcomeHunterLadder(
      {
        matterKey: matter.matterKey,
        matter,
        now: new Date('2026-05-14T12:00:00Z'),
        jobId: 'job_step3',
        leaseToken: 'lease_step3',
      },
      {
        writerClient: {
          listMatters: async () => ({ matters: [matter] }),
          archiveDoc: async (req) => {
            const hash = computeContentHash(req.extractedText)
            archivedHashes.set('doc_video_1', hash)
            expect(req.docKind).toBe('video_transcript')
            expect(req.extractedText).toContain('[[Section 00:14:22]]\nClerk:')
            return {
              sourceDocumentId: 'doc_video_1',
              contentHash: hash,
              changed: true,
            }
          },
          submitCandidate: async (req) => {
            submittedCandidate = req.candidate
            return {
              outcome: 'accepted',
              matterId: matter.matterId,
              eventId: 'evt_vid_1',
              reasons: [],
            }
          },
        },
        reviewerClient: {
          attest: async () => ({ attestationId: 'att_step3' }),
        },
        sourceFetcher,
        bulkRunner,
        frontierRunner,
        reviewers: [reviewer],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(result.resolutionStep).toBe(3)
    expect(result.outcome).toBe('resolved_video')
    expect(result.disposition.outcome).toBe('published')
    expect(submittedCandidate?.sourceBasis).toBe('meeting_video')
    expect(submittedCandidate?.citations[0].locator).toBe('Section 00:14:22')
    expect(submittedCandidate?.citations[0].timestampSec).toBe(862)
  })

  it('Step 4: uses America/Chicago calendar day so late-night CDT does not prematurely trigger record_missing', async () => {
    const matter = makeAwaitingMatter()
    // 2026-05-12 + 14 lag + 7 grace = 2026-06-02
    // 2026-06-02T03:30:00Z is 2026-06-01 22:30 CDT in America/Chicago (still BEFORE deadline!)
    const lateNightChicagoBeforeDeadline = new Date('2026-06-02T03:30:00Z')
    expect(toChicagoIsoDay(lateNightChicagoBeforeDeadline)).toBe('2026-06-01')

    const result = await runOutcomeHunterLadder(
      {
        matterKey: matter.matterKey,
        matter,
        now: lateNightChicagoBeforeDeadline,
        jobId: 'job_chicago_tz',
        leaseToken: 'lease_chicago_tz',
      },
      {
        writerClient: {
          listMatters: async () => ({ matters: [matter] }),
          archiveDoc: async () => ({
            sourceDocumentId: 'unused',
            contentHash: 'unused',
            changed: false,
          }),
          submitCandidate: async () => {
            throw new Error(
              'Should not file record_missing before America/Chicago deadline',
            )
          },
        },
        reviewerClient: {
          attest: async () => ({ attestationId: 'unused' }),
        },
        sourceFetcher: {
          async pollOutcomeSource() {
            return []
          },
        },
        bulkRunner: mockRunner(
          'deepseek',
          'deepseek/deepseek-v4-flash',
          'deepseek',
          () => ({ found: false }),
        ),
        frontierRunner: mockRunner('anthropic', 'claude-code', 'anthropic', () => ({
          found: false,
        })),
        reviewers: [
          mockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
            verdict: 'approved',
            matterLinkConfirmed: true,
            notes: 'ok',
            issues: [],
          })),
        ],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(result.resolutionStep).toBe(4)
    expect(result.outcome).toBe('still_awaiting')
    expect(result.expectedDeadlineDay).toBe('2026-06-02')
    expect(result.disposition.outcome).toBe('no_actionable_items')
  })

  it('Step 4: emits record_missing + polite La. R.S. 44:1 PRR draft when overdue past lag + grace days', async () => {
    const matter = makeAwaitingMatter()
    const overdueNow = new Date('2026-06-05T14:00:00Z')

    const sourceFetcher: OutcomeSourceFetcher = {
      async pollOutcomeSource() {
        return [{
          title: 'Previous session', url: 'https://lafayette.example.gov/previous.pdf',
          docKind: 'minutes', fetchMethod: 'official_link',
        }]
      },
      async fetchVideoTranscript() {
        return null
      },
    }

    const bulkRunner = mockRunner(
      'deepseek',
      'deepseek/deepseek-v4-flash',
      'deepseek',
      () => ({ indices: [], complete: true }),
    )
    const frontierRunner = mockRunner(
      'anthropic',
      'claude-code',
      'anthropic',
      () => ({ found: false }),
    )
    const reviewer = mockRunner(
      'meta',
      'meta/muse-ember-1.1',
      'meta',
      () => ({
        verdict: 'approved',
        matterLinkConfirmed: true,
        notes: 'All sources checked; overdue window confirmed.',
        issues: [],
      }),
    )

    let submittedCandidate: V3CandidatePayload | undefined
    const result = await runOutcomeHunterLadder(
      {
        matterKey: matter.matterKey,
        matter,
        now: overdueNow,
        jobId: 'job_step4',
        leaseToken: 'lease_step4',
      },
      {
        writerClient: {
          listMatters: async () => ({ matters: [matter] }),
          archiveDoc: async () => ({
            sourceDocumentId: 'unused',
            contentHash: 'unused',
            changed: false,
          }),
          submitCandidate: async (req) => {
            submittedCandidate = req.candidate
            return {
              outcome: 'accepted',
              matterId: matter.matterId,
              eventId: 'evt_missing_1',
              reasons: [],
            }
          },
        },
        reviewerClient: {
          attest: async () => ({ attestationId: 'att_step4' }),
        },
        sourceFetcher,
        bulkRunner,
        frontierRunner,
        reviewers: [reviewer],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(result.resolutionStep).toBe(4)
    expect(result.outcome).toBe('record_missing_drafted')
    expect(result.disposition.outcome).toBe('published')
    expect(result.expectedDeadlineDay).toBe('2026-06-02')
    expect(result.prrDraft?.subject).toContain('La. R.S. 44:1')
    expect(result.prrDraft?.bodyText).toContain('La. R.S. 44:1 et seq.')
    expect(result.prrDraft?.bodyText).toContain('Ordinance 2026-42')
    expect(result.prrDraft?.bodyText).toContain(
      'https://lafayette.example.gov/minutes',
    )
    expect(submittedCandidate?.proposedState).toBe('record_missing')
    expect(submittedCandidate?.eventKind).toBe('missing_record')
    expect(submittedCandidate?.visualBlocks[0].kind).toBe('missing_record')
  })

  it('discovers official PDF links on listing pages (never uploading raw listing HTML) and filters disallowed hosts', async () => {
    const fetcher = createFirecrawlOutcomeSourceFetcher({
      fetchFn: async () =>
        new Response(
          '<html><body><h1>Minutes</h1><a href="/docs/2026-05-minutes.pdf">May 2026 Approved Minutes</a><a href="/about">About Us</a></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        ),
      fetchVideoTranscript: async (url) => ({
        title: 'Injected Video Transcript',
        url,
        format: 'plain',
        rawContent: '00:01:00 Motion passed.',
      }),
    })

    const discovered = await fetcher.pollOutcomeSource(
      'https://www.lafayettela.gov/minutes',
    )
    expect(discovered).toEqual([
      {
        title: 'May 2026 Approved Minutes',
        url: 'https://www.lafayettela.gov/docs/2026-05-minutes.pdf',
        docKind: 'minutes',
        fetchMethod: 'official_link',
      },
    ])
    expect(discovered[0].text).toBeUndefined()
    expect(fetcher.fetchVideoTranscript).toBeDefined()

    const polledUrls: string[] = []
    const fetchedOfficialUrls: string[] = []
    let submittedReq: { jobId?: string; leaseToken?: string } | undefined

    const fetchMock: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/api/v3/newsroom/matters')) {
        return new Response(
          JSON.stringify({
            matters: [
              {
                _id: 'matter_joined_1',
                matterKey: 'lafayette-parish:ord-2026-88',
                slug: 'lafayette-ord-2026-88',
                bodySlug: 'lafayette-parish',
                jurisdictionSlug: 'lafayette-parish',
                category: 'contracts_spending',
                title: 'Drainage Pipe Replacement',
                plainSummary: 'Pending minutes for drainage pipe replacement.',
                state: 'awaiting_record',
                anchorType: 'ordinance',
                anchorValue: 'PO-088-2026',
                scheduledDay: '2026-05-01',
                latestEventDay: '2026-04-28',
                sourceBasis: 'official_record',
                priorityScore: 80,
                checkedSources: [],
                trackerSlugs: [],
                bodyName: 'Lafayette City-Parish Council',
                expectedMinutesLagDays: 10,
                graceDays: 5,
                allowedHosts: ['www.lafayettela.gov'],
                outcomeSources: [
                  {
                    label: 'Official Council Minutes',
                    url: 'https://www.lafayettela.gov/minutes',
                    kind: 'html',
                  },
                ],
              },
            ],
            events: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.endsWith('/api/v3/newsroom/fetch-official-url')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { url: string }
        fetchedOfficialUrls.push(body.url)
        return new Response(
          JSON.stringify({
            sourceDocumentId: 'doc_1',
            contentHash: 'hash_1',
            changed: true,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.endsWith('/api/v3/newsroom/attest')) {
        return new Response(JSON.stringify({ attestationId: 'att_joined_1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith('/api/v3/newsroom/submit')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          jobId?: string
          leaseToken?: string
          today?: string
        }
        expect(body.today).toBeUndefined()
        submittedReq = { jobId: body.jobId, leaseToken: body.leaseToken }
        return new Response(
          JSON.stringify({
            accepted: true,
            matterId: 'matter_joined_1',
            eventId: 'evt_missing_1',
            reasons: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const client = new ConvexNewsroomClient({
      siteUrl: 'https://convex.example.test',
      newsroomToken: 'worker-secret-token-1234567890',
      reviewerToken: 'reviewer-secret-token-0987654321',
      fetchFn: fetchMock,
    })

    const result = await runOutcomeHunterLadder(
      {
        matterKey: 'lafayette-parish:ord-2026-88',
        bodySlug: 'lafayette-parish',
        now: new Date('2026-05-17T15:00:00Z'),
        jobId: 'job_lease_1',
        leaseToken: 'lease_tok_1',
      },
      {
        writerClient: client,
        reviewerClient: client,
        sourceFetcher: {
          async pollOutcomeSource(url) {
            polledUrls.push(url)
            return [
              {
                title: 'Rogue External PDF',
                url: 'https://evil.example.net/fake-minutes.pdf',
                docKind: 'minutes',
              },
            ]
          },
        },
        bulkRunner: mockRunner(
          'deepseek',
          'deepseek/deepseek-v4-flash',
          'deepseek',
          () => ({ found: false }),
        ),
        frontierRunner: mockRunner('anthropic', 'claude-code', 'anthropic', () => ({
          found: false,
        })),
        reviewers: [
          mockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
            verdict: 'approved',
            matterLinkConfirmed: true,
            notes: 'Verified overdue missing record.',
            issues: [],
          })),
        ],
        harnessVersion: 'v3.0.0',
      },
    )

    expect(polledUrls).toEqual(['https://www.lafayettela.gov/minutes'])
    expect(fetchedOfficialUrls).toEqual([])
    expect(result.resolutionStep).toBe(4)
    expect(result.outcome).toBe('still_awaiting')
    expect(result.checkedSources).toEqual([])
    expect(result.expectedDeadlineDay).toBe('2026-05-16')
    expect(submittedReq).toBeUndefined()
  })
})

it('reports a failed portal instead of completing a hunt or drafting a missing record', async () => {
  const matter = makeAwaitingMatter()
  const submitCandidate = vi.fn()
  const onPortalCheck = vi.fn()
  const runner = mockRunner('openai','gpt-6.3-astra','openai',()=>({found:false}))
  await expect(runOutcomeHunterLadder({
    matterKey:matter.matterKey, matter, jobId:'retry',leaseToken:'lease',now:new Date('2026-06-06T12:00:00Z'),
  },{
    writerClient:{listMatters:vi.fn(),archiveDoc:vi.fn(),submitCandidate},
    bulkRunner:runner,frontierRunner:runner,harnessVersion:'v3.0.0',
    onPortalCheck,
    sourceFetcher:{pollOutcomeSource:async()=>{throw Object.assign(new Error('private details'), {code:'ECONNREFUSED'})}},
  })).rejects.toThrow('Outcome check incomplete')
  expect(onPortalCheck).toHaveBeenCalledWith({discovered:0, selected:0, complete:false, failure:'listing',code:'ECONNREFUSED'})
  expect(submitCandidate).not.toHaveBeenCalled()
})

it('only fetches selected original links and refuses invalid model indices',async()=>{
 const {selectOutcomeLinks}=await import('./workflows/outcomeLinks.js')
 const docs=['2026','2025','2024'].map(year=>({title:year,url:'https://parish.example.gov/'+year+'.pdf',docKind:'minutes' as const}))
 const runner=(indices:unknown[])=>mockRunner('openai','gpt-6.3-astra','openai',()=>({indices,complete:false}))
 expect(await selectOutcomeLinks(runner([]),makeAwaitingMatter(),[])).toEqual({documents:[],complete:false})
 expect(await selectOutcomeLinks(runner([0,0]),makeAwaitingMatter(),docs)).toEqual({documents:[docs[0]],complete:false})
 for(const indices of [[-1],[3],['https://other.example/'],[0,1,2]]){
  await expect(selectOutcomeLinks(runner(indices),makeAwaitingMatter(),docs)).rejects.toThrow('Invalid outcome link selection')
 }
})

it('passes matter to createOutcomeVideoTranscriptFetcher in Step 3 without double-archiving', async () => {
  const { createOutcomeVideoTranscriptFetcher } = await import('./cli.js')
  const archiveDoc = vi.fn(async () => ({
    sourceDocumentId: 'doc_video_live_1',
    contentHash: 'hash_video_live_1',
    status: 'new' as const,
  }))
  const submitCandidate = vi.fn(async () => ({
    outcome: 'accepted' as const,
    accepted: true,
    matterId: 'matter_vid_1',
    eventId: 'evt_vid_1',
    reasons: [],
  }))
  const attest = vi.fn(async () => ({ attestationId: 'att_vid_1' }))

  const vttBody = [
    'WEBVTT',
    '',
    '00:05:10.000 --> 00:05:25.000',
    'The council voted 5 to 0 to approve the $950,000 drainage contract.',
  ].join('\n')

  const fetchImpl: typeof globalThis.fetch = vi.fn(async () => {
    return new Response(vttBody, {
      status: 200,
      headers: { 'content-type': 'text/vtt' },
    })
  })

  const matter = {
    ...makeAwaitingMatter(),
    outcomeSources: [],
    allowedVideoHosts: ['media.lafayettela.gov'],
    videoSources: [
      {
        label: 'Council Meeting Video',
        url: 'https://media.lafayettela.gov/meetings/2026-05-01.vtt',
        kind: 'video',
      },
    ],
  }

  const fetchVideoTranscript = createOutcomeVideoTranscriptFetcher({
    writerClient: { archiveDoc },
    harnessVersion: 'v3.0.0',
    fetchImpl,
  })

  let sawVideoDocInFrontier = false
  const result = await runOutcomeHunterLadder(
    {
      matterKey: matter.matterKey,
      matter,
      now: new Date('2026-05-06T12:00:00Z'),
      jobId: 'job_vid_1',
      leaseToken: 'lease_vid_1',
    },
    {
      writerClient: {
        listMatters: vi.fn(async () => ({ matters: [matter], events: [] })),
        archiveDoc,
        submitCandidate,
      },
      reviewerClient: {
        attest,
      },
      sourceFetcher: {
        pollOutcomeSource: async () => [],
        fetchVideoTranscript,
      },
      bulkRunner: mockRunner(
        'deepseek',
        'deepseek/deepseek-v4-flash',
        'deepseek',
        () => ({
          found: false,
        }),
      ),
      frontierRunner: mockRunner(
        'anthropic',
        'claude-code',
        'anthropic',
        (prompt) => {
          if (prompt.includes('[[Section 00:05:10]]')) {
            sawVideoDocInFrontier = true
          }
          return { found: false }
        },
      ),
      reviewers: [
        mockRunner('meta', 'meta/muse-ember-1.1', 'meta', () => ({
          verdict: 'approved',
          matterLinkConfirmed: true,
          notes: 'ok',
          issues: [],
        })),
      ],
      harnessVersion: 'v3.0.0',
    },
  )

  expect(fetchImpl).toHaveBeenCalledTimes(1)
  expect(archiveDoc).toHaveBeenCalledTimes(1)
  expect(sawVideoDocInFrontier).toBe(true)
  expect(result.checkedSources).toHaveLength(1)
  expect(result.checkedSources[0].url).toBe(
    'https://media.lafayettela.gov/meetings/2026-05-01.vtt',
  )
})
