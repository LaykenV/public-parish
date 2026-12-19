import { convexTest } from 'convex-test'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { internal } from '../_generated/api'
import type { Id } from '../_generated/dataModel'
import schema from '../schema'
import { modules } from '../test.setup'
import {
  extractMatterSlugsFromEmail,
  hasOutcomeClaim,
  isV3NoticeState,
  matterUrl,
  parseMatterKeyFromDeliveryKey,
  parseTimestampSec,
  strictCivicOnly,
  strictSupportedAnswer,
  summarizeVisualBlocks,
  v3AlertHeadlineFromSubject,
  v3NoticeAnswer,
  v3StateLabel,
  v3SubjectMatchesHeadline,
} from './askSupport'
import type { V3RetrievedMatter } from './askSupport'

const SITE = 'https://test-deployment.convex.site'
const PUBLIC = 'https://www.publicparish.com'

function setup() {
  return convexTest(schema, modules)
}
type Harness = ReturnType<typeof setup>

async function seedV3Matter(
  t: Harness,
  input: {
    slug: string
    matterKey?: string
    bodySlug?: string
    jurisdictionSlug?: 'lafayette-parish' | 'east-baton-rouge-parish' | 'louisiana'
    category?: 'coastal_infra' | 'utilities' | 'tax_breaks' | 'contracts_spending'
    title: string
    plainSummary: string
    state:
      | 'upcoming'
      | 'awaiting_record'
      | 'outcome_verified'
      | 'deferred'
      | 'withdrawn'
      | 'in_committee'
      | 'record_missing'
    scheduledDay?: string
    latestEventDay?: string
    priorityScore?: number
    trackerSlugs?: Array<string>
    searchText?: string
    docText: string
    docUrl?: string
    docTable?: 'sourceDocuments' | 'v3WorkerDocuments'
    citations: Array<{ id: string; quote: string; locator: string; url?: string }>
    eventKind?:
      | 'notice'
      | 'hearing_scheduled'
      | 'adopted'
      | 'voted'
      | 'deferred'
      | 'missing_record'
  },
) {
  return await t.run(async (ctx) => {
    const bodySlug = input.bodySlug ?? 'lafayette-parish'
    const jurisdictionSlug = input.jurisdictionSlug ?? 'lafayette-parish'
    const docUrl =
      input.docUrl ?? `https://www.lafayettela.gov/records/${input.slug}.pdf`

    let source = await ctx.db
      .query('sources')
      .withIndex('by_slug', (q) => q.eq('slug', bodySlug))
      .unique()
    if (!source) {
      const sourceId = await ctx.db.insert('sources', {
        slug: bodySlug,
        name: 'Lafayette Parish Council',
        jurisdictionSlug,
        category: 'parish',
        rootUrl: 'https://www.lafayettela.gov',
        allowedHosts: ['www.lafayettela.gov'],
        adapterType: 'html',
        cadenceHours: 24,
        status: 'active',
      })
      source = (await ctx.db.get('sources', sourceId))!
    }

    const existingBody = await ctx.db
      .query('v3Bodies')
      .withIndex('by_slug', (q) => q.eq('slug', bodySlug))
      .unique()
    if (!existingBody) {
      await ctx.db.insert('v3Bodies', {
        slug: bodySlug,
        name: 'Lafayette Parish Council',
        jurisdictionSlug,
        category: 'parish',
        urls: ['https://www.lafayettela.gov'],
        outcomeSources: [],
        checkIntervalHours: 24,
        expectedMinutesLagDays: 7,
        graceDays: 3,
        status: 'active',
      })
    }

    const docId: Id<'sourceDocuments'> | Id<'v3WorkerDocuments'> =
      input.docTable === 'v3WorkerDocuments'
        ? await ctx.db.insert('v3WorkerDocuments', {
            bodySlug,
            jurisdictionSlug,
            url: docUrl,
            title: input.title,
            contentHash: `hash-${input.slug}`,
            extractedText: input.docText,
            docKind: input.state === 'outcome_verified' ? 'minutes' : 'agenda',
            archivedAt: Date.now(),
          })
        : await ctx.db.insert('sourceDocuments', {
            sourceId: source._id,
            url: docUrl,
            title: input.title,
            contentHash: `hash-${input.slug}`,
            extractedText: input.docText,
            extractedTextTruncated: false,
            fetchedAt: Date.now(),
            status: 'extracted',
          })

    const matterKey = input.matterKey ?? `${bodySlug}:${input.slug}`
    const attestationId = await ctx.db.insert('v3ReviewAttestations', {
      payloadHash: `p-${input.slug}`,
      evidenceHash: `e-${input.slug}`,
      verdict: 'approved',
      reviewerProvider: 'openrouter',
      reviewerModel: 'meta/muse-ember-1.1',
      matterLinkConfirmed: true,
      notes: 'Verified',
      harnessVersion: 'v3-test',
      createdAt: Date.now(),
    })

    const matterId = await ctx.db.insert('v3Matters', {
      matterKey,
      slug: input.slug,
      bodySlug,
      jurisdictionSlug,
      category: input.category ?? 'coastal_infra',
      title: input.title,
      plainSummary: input.plainSummary,
      state: input.state,
      anchorType: 'ordinance',
      anchorValue: 'ORD-2026-42',
      ...(input.scheduledDay ? { scheduledDay: input.scheduledDay } : {}),
      latestEventDay: input.latestEventDay ?? '2026-12-18',
      sourceBasis: 'official_record',
      priorityScore: input.priorityScore ?? 85,
      priorityRationale: 'High public impact.',
      alertEligible: true,
      checkedSources: [{ name: 'Council portal', url: docUrl, checkedAt: 1 }],
      lastCheckedAt: Date.now(),
      trackerSlugs: input.trackerSlugs ?? [],
      legacyReceiptSlugs: [],
      harnessVersion: 'v3-test',
      updatedAt: Date.now(),
      searchText:
        input.searchText ?? `${input.title} ${input.plainSummary} ${input.slug}`,
    })

    const eventId = await ctx.db.insert('v3MatterEvents', {
      matterId,
      matterKey,
      eventKind:
        input.eventKind ??
        (input.state === 'outcome_verified' ? 'adopted' : 'hearing_scheduled'),
      eventDay: input.latestEventDay ?? '2026-12-18',
      headline: input.title,
      plainSummary: input.plainSummary,
      evidenceDocIds: [docId],
      citations: input.citations.map((c) => ({
        id: c.id,
        sourceDocumentId: docId,
        contentHash: `hash-${input.slug}`,
        quote: c.quote,
        locator: c.locator,
        url: c.url ?? docUrl,
        docKind: input.state === 'outcome_verified' ? 'minutes' : 'agenda',
      })),
      visualBlocks: [],
      sourceBasis: 'official_record',
      writerModel: 'google/gemini-4-neon',
      writerProvider: 'google',
      reviewerModel: 'meta/muse-ember-1.1',
      reviewerProvider: 'openrouter',
      payloadHash: `p-${input.slug}`,
      evidenceHash: `e-${input.slug}`,
      reviewAttestationId: attestationId,
      harnessVersion: 'v3-test',
      publishedAt: Date.now(),
    })

    await ctx.db.patch('v3Matters', matterId, { latestEventId: eventId })
    return { matterId, eventId, docId, attestationId, matterKey }
  })
}

async function setReaderMode(t: Harness, readerMode: 'v2' | 'v3') {
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query('v3CutoverConfig')
      .withIndex('by_key', (q) => q.eq('key', 'default'))
      .unique()
    if (existing) {
      await ctx.db.patch('v3CutoverConfig', existing._id, {
        readerMode,
        updatedAt: Date.now(),
      })
    } else {
      await ctx.db.insert('v3CutoverConfig', {
        key: 'default',
        readerMode,
        alertsMode: 'paused',
        updatedAt: Date.now(),
      })
    }
  })
}

beforeEach(() => {
  vi.stubEnv('CONVEX_SITE_URL', SITE)
  vi.stubEnv('PUBLIC_SITE_URL', PUBLIC)
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('v3 askSupport pure helpers', () => {
  test('matterUrl builds canonical /matter/<slug> URL', () => {
    expect(matterUrl(SITE, 'lafayette-drainage-bond')).toBe(
      `${PUBLIC}/matter/lafayette-drainage-bond`,
    )
  })

  test('v3StateLabel distinguishes upcoming, awaiting_record, record_missing, and outcome_verified', () => {
    expect(
      v3StateLabel({ state: 'upcoming', scheduledDay: '2026-12-22' }, '2026-12-18'),
    ).toEqual({
      status: 'Upcoming',
      note: 'Scheduled for Dec. 22, 2026. No vote or outcome has been verified yet.',
    })
    expect(
      v3StateLabel(
        { state: 'awaiting_record', scheduledDay: '2026-12-10' },
        '2026-12-18',
      ).note,
    ).toContain("haven't verified the result")
    expect(
      v3StateLabel(
        { state: 'record_missing', scheduledDay: '2026-12-01' },
        '2026-12-18',
      ).status,
    ).toBe('Record missing')
    expect(
      v3StateLabel({ state: 'outcome_verified' }, '2026-12-18').status,
    ).toBe('Outcome verified')
  })

  test('summarizeVisualBlocks hides vote_breakdown on non-decided states and marks past action_window as past', () => {
    const valid = new Set(['c1', 'c2'])
    const blocks = [
      {
        kind: 'vote_breakdown' as const,
        outcome: 'passed' as const,
        yes: 5,
        no: 0,
        summary: 'Passed 5-0',
        citationId: 'c1',
      },
      {
        kind: 'action_window' as const,
        actionLabel: 'Public hearing',
        deadlineDay: '2026-12-10',
        howToParticipate: 'Speak at 6 PM',
        citationId: 'c2',
      },
    ]
    const awaitingFacts = summarizeVisualBlocks(
      blocks,
      valid,
      'awaiting_record',
      '2026-12-18',
    )
    expect(awaitingFacts.some((b) => b.kind === 'vote_breakdown')).toBe(false)
    expect(awaitingFacts[0]).toMatchObject({
      kind: 'action_window',
      status: 'past_date',
      wasScheduledFor: '2026-12-10',
    })

    const verifiedFacts = summarizeVisualBlocks(
      blocks,
      valid,
      'outcome_verified',
      '2026-12-18',
    )
    expect(verifiedFacts.some((b) => b.kind === 'vote_breakdown')).toBe(true)
  })

  test('v3NoticeAnswer strips hallucinated vote claims on awaiting_record matters', () => {
    const matter = {
      matterId: 'm1' as Id<'v3Matters'>,
      matterKey: 'lafayette-parish:drainage',
      slug: 'lafayette-drainage-agenda',
      bodySlug: 'lafayette-parish',
      bodyName: 'Lafayette Parish Council',
      jurisdictionSlug: 'lafayette-parish' as const,
      category: 'coastal_infra' as const,
      title: 'Lafayette considers $4 million drainage contract',
      headline: 'Lafayette considers $4 million drainage contract',
      plainSummary: 'Agenda item proposes a $4 million drainage contract.',
      state: 'awaiting_record' as const,
      anchorType: 'ordinance' as const,
      scheduledDay: '2026-12-10',
      latestEventDay: '2026-12-08',
      sourceBasis: 'official_record' as const,
      publishedAt: Date.parse('2026-12-08T12:00:00Z'),
      trackerSlugs: [],
      events: [],
      citations: [
        {
          id: 'c1',
          sourceDocumentId: 'd1' as Id<'sourceDocuments'>,
          contentHash: 'h',
          quote:
            'Agenda item 4 proposes a $4 million drainage contract for Bayou Vermilion on December 10, 2026.',
          locator: 'Page 1',
          url: 'https://www.lafayettela.gov/records/agenda.pdf',
          docKind: 'agenda' as const,
        },
      ],
      visualBlocks: [],
      checkedSourceUrls: [],
    } satisfies V3RetrievedMatter

    const guarded = v3NoticeAnswer(
      SITE,
      matter,
      '2026-12-18',
      'The council approved the $4 million drainage contract 5-0.',
      [matter.citations[0].quote],
    )
    expect(guarded).not.toBeNull()
    expect(guarded!.outcome).toBe('answered')
    expect(guarded!.answer).toContain('Awaiting official record')
    expect(guarded!.answer).toContain("We haven't verified the result.")
    expect(guarded!.answer).not.toMatch(/approved|5-0/)
    expect(guarded!.citations[0].receiptUrl).toBe(
      `${PUBLIC}/matter/lafayette-drainage-agenda`,
    )
    expect(guarded!.citations[0].locator).toBe('Page 1')
  })

  test('isV3NoticeState includes in_committee and v3NoticeAnswer guards in_committee matters against idiomatic approvals', () => {
    expect(isV3NoticeState('upcoming')).toBe(true)
    expect(isV3NoticeState('awaiting_record')).toBe(true)
    expect(isV3NoticeState('record_missing')).toBe(true)
    expect(isV3NoticeState('in_committee')).toBe(true)
    expect(isV3NoticeState('outcome_verified')).toBe(false)
    expect(isV3NoticeState('deferred')).toBe(false)
    expect(isV3NoticeState('withdrawn')).toBe(false)

    const committeeMatter = {
      matterId: 'm2' as Id<'v3Matters'>,
      matterKey: 'lafayette-parish:drainage-committee',
      slug: 'lafayette-drainage-bond-committee',
      bodySlug: 'lafayette-parish',
      bodyName: 'Lafayette Parish Council',
      jurisdictionSlug: 'lafayette-parish' as const,
      category: 'coastal_infra' as const,
      title: 'Drainage bond referred to finance committee',
      headline: 'Drainage bond referred to finance committee',
      plainSummary: 'Consideration of the drainage bond.',
      state: 'in_committee' as const,
      anchorType: 'ordinance' as const,
      latestEventDay: '2026-12-12',
      sourceBasis: 'official_record' as const,
      publishedAt: Date.parse('2026-12-12T12:00:00Z'),
      trackerSlugs: [],
      events: [],
      citations: [
        {
          id: 'c1',
          sourceDocumentId: 'd1' as Id<'sourceDocuments'>,
          contentHash: 'h',
          quote: 'Consideration of the drainage bond.',
          locator: 'Page 2',
          url: 'https://www.lafayettela.gov/records/committee.pdf',
          docKind: 'agenda' as const,
        },
      ],
      visualBlocks: [],
      checkedSourceUrls: [],
    } satisfies V3RetrievedMatter

    const guarded = v3NoticeAnswer(
      SITE,
      committeeMatter,
      '2026-12-18',
      'The council gave the drainage bond the green light.',
      ['Consideration of the drainage bond.'],
    )
    expect(guarded).not.toBeNull()
    expect(guarded!.outcome).toBe('answered')
    expect(guarded!.answer).toContain('In committee')
    expect(guarded!.answer).toContain('No final vote has been verified.')
    expect(guarded!.answer).not.toMatch(/green light|approved|passed/i)
    expect(guarded!.citations[0]).toMatchObject({
      pdfUrl: 'https://www.lafayettela.gov/records/committee.pdf',
      locator: 'Page 2',
    })
  })

  test('strictSupportedAnswer and strictCivicOnly block idiomatic approval paraphrases', () => {
    const question = 'What is happening with the drainage bond?'
    const evidence = ['Consideration of the drainage bond.']

    expect(
      hasOutcomeClaim('The council gave the drainage bond the green light.'),
    ).toBe(true)
    expect(
      strictSupportedAnswer(
        question,
        'The council gave the drainage bond the green light.',
        evidence,
      ),
    ).toBe(false)
    expect(
      strictSupportedAnswer(
        question,
        'The council signed off on the drainage bond.',
        evidence,
      ),
    ).toBe(false)
    expect(
      strictSupportedAnswer(
        question,
        'The council okayed and moved ahead with the drainage bond.',
        evidence,
      ),
    ).toBe(false)
    expect(
      strictCivicOnly(
        question,
        'In Louisiana, the council gave the drainage bond the green light.',
      ),
    ).toBe(false)
    expect(
      strictCivicOnly(
        'What is ITEP and how does it affect local schools?',
        'In Louisiana, ITEP lets a manufacturer skip part of its local property tax for a set number of years.',
      ),
    ).toBe(true)
  })

  test('blocks noun-phrase approval paraphrases in strictCivicOnly and strictSupportedAnswer and preserves schedule citation in v3NoticeAnswer', () => {
    const unsupportedApproval =
      'In Louisiana, the council has given final approval to the drainage bond.'
    expect(
      strictCivicOnly('What is happening with the drainage bond?', unsupportedApproval),
    ).toBe(false)
    expect(
      strictCivicOnly('How do drainage bonds work in Louisiana?', unsupportedApproval),
    ).toBe(false)
    expect(
      strictSupportedAnswer(
        'What is happening with the drainage bond?',
        unsupportedApproval,
        ['The drainage bond funds flood protection.'],
        'The drainage bond funds flood protection.',
      ),
    ).toBe(false)

    const twoDocMatter = {
      matterId: 'm_notice_2doc' as Id<'v3Matters'>,
      matterKey: 'lafayette-parish:drainage-bond-2026',
      slug: 'lafayette-drainage-bond-2026',
      title: 'Lafayette drainage bond proposal',
      headline: 'Lafayette drainage bond proposal',
      plainSummary: 'The drainage bond funds flood protection.',
      bodySlug: 'lafayette-parish',
      bodyName: 'Lafayette Parish Council',
      jurisdictionSlug: 'lafayette-parish' as const,
      category: 'coastal_infra' as const,
      state: 'upcoming' as const,
      anchorType: 'none' as const,
      scheduledDay: '2026-12-28',
      latestEventDay: '2026-12-18',
      sourceBasis: 'official_record' as const,
      priorityScore: 80,
      trackerSlugs: [],
      checkedSourceUrls: [],
      events: [],
      visualBlocks: [],
      citations: [
        {
          id: 'c-doc1',
          sourceDocumentId: 'doc_packet_1' as Id<'sourceDocuments'>,
          docKind: 'agenda' as const,
          contentHash: 'hash-packet-1',
          quote: 'The drainage bond funds flood protection.',
          url: 'https://www.lafayettela.gov/docs/packet-1.pdf',
          locator: 'Page 1',
        },
        {
          id: 'c-doc2',
          sourceDocumentId: 'doc_notice_2' as Id<'sourceDocuments'>,
          docKind: 'notice' as const,
          contentHash: 'hash-notice-2',
          quote: 'Public hearing on the drainage bond is scheduled for December 28, 2026.',
          url: 'https://www.lafayettela.gov/docs/hearing-notice-2.pdf',
          locator: 'Page 9',
        },
      ],
      visualFacts: [],
      publishedAt: Date.now(),
    }

    const notice = v3NoticeAnswer(
      'https://www.publicparish.com',
      twoDocMatter,
      '2026-12-18',
      'The drainage bond funds flood protection.',
      ['The drainage bond funds flood protection.'],
    )
    expect(notice).not.toBeNull()
    expect(notice!.outcome).toBe('answered')
    // Must include Doc #2 Page 9 (the schedule citation), not hide it behind Doc #1 Page 1.
    expect(
      notice!.citations.some(
        (c) =>
          c.pdfUrl === 'https://www.lafayettela.gov/docs/hearing-notice-2.pdf' &&
          c.locator === 'Page 9',
      ),
    ).toBe(true)
    expect(
      notice!.citations.some(
        (c) =>
          c.pdfUrl === 'https://www.lafayettela.gov/docs/packet-1.pdf' &&
          c.locator === 'Page 1',
      ),
    ).toBe(true)
  })

  test('parseTimestampSec parses HH:MM:SS and MM:SS section locators without matching page numbers', () => {
    expect(parseTimestampSec('Section 00:14:25')).toBe(865)
    expect(parseTimestampSec('Section 1:02:03')).toBe(3723)
    expect(parseTimestampSec('Section 14:25')).toBe(865)
    expect(parseTimestampSec('Page 4')).toBeUndefined()
    expect(parseTimestampSec('Section 3.2')).toBeUndefined()
    expect(parseTimestampSec('Not stated')).toBeUndefined()
  })

  test('inbound email helpers parse V3 subjects, /matter/<slug> URLs, and delivery keys', () => {
    expect(
      v3AlertHeadlineFromSubject('Re: New update: Lafayette approves $4M bond'),
    ).toEqual({
      prefix: 'New update:',
      headline: 'Lafayette approves $4M bond',
    })
    expect(
      v3AlertHeadlineFromSubject('Fwd: Correction: Updated drainage total'),
    ).toEqual({
      prefix: 'Correction:',
      headline: 'Updated drainage total',
    })
    expect(
      v3AlertHeadlineFromSubject('Re: New receipt: Legacy headline'),
    ).toBeNull()

    const long = 'X'.repeat(200)
    const truncated = `New update: ${long}`.slice(0, 150)
    const parsed = v3AlertHeadlineFromSubject(`Re: ${truncated}`)!
    expect(v3SubjectMatchesHeadline(parsed.prefix, parsed.headline, long)).toBe(
      true,
    )

    expect(
      extractMatterSlugsFromEmail({
        text: 'Read the matter: https://www.publicparish.com/matter/ebr-drainage-bond\nReport an error: https://www.publicparish.com/matter/ebr-drainage-bond#correction',
      }),
    ).toEqual(['ebr-drainage-bond'])

    const subId = 'sub123' as Id<'emailSubscribers'>
    expect(
      parseMatterKeyFromDeliveryKey(
        `v3:instant:${subId}:lafayette-parish:ord-2026-42:evt999`,
        subId,
      ),
    ).toBe('lafayette-parish:ord-2026-42')
    expect(
      parseMatterKeyFromDeliveryKey(`instant:${subId}:rcpt1`, subId),
    ).toBeNull()
  })
})

describe('v3 askSupport convex-test retrieval', () => {
  test('returns active=false when v3CutoverConfig is absent or readerMode is v2', async () => {
    const t = setup()
    const absent = await t.query(internal.ask.v3Retrieve, {
      question: 'What happened with Lafayette drainage?',
    })
    expect(absent.active).toBe(false)
    expect(absent.matters).toEqual([])

    await setReaderMode(t, 'v2')
    const v2 = await t.query(internal.ask.v3Retrieve, {
      question: 'What happened with Lafayette drainage?',
    })
    expect(v2.active).toBe(false)
  })

  test('retrieves verified citations, strips unverified quotes, excludes superseded events, and supports worker docs', async () => {
    const t = setup()
    await setReaderMode(t, 'v3')
    const verifiedQuote =
      'The Lafayette Parish Council adopted Ordinance 2026-42 funding $4,200,000 for Bayou Vermilion drainage.'
    const seeded = await seedV3Matter(t, {
      slug: 'lafayette-bayou-drainage',
      title: 'Lafayette approves $4.2 million Bayou Vermilion drainage project',
      plainSummary: 'Council adopted a $4.2 million drainage appropriation.',
      state: 'outcome_verified',
      docTable: 'v3WorkerDocuments',
      docText: `[[Page 1]]\nLAFAYETTE PARISH COUNCIL MINUTES\n${verifiedQuote}\nVote was 5-0.`,
      citations: [
        { id: 'c-good', quote: verifiedQuote, locator: 'Page 1' },
        {
          id: 'c-fake',
          quote: 'This quote does not exist anywhere in the archived document.',
          locator: 'Page 2',
        },
      ],
    })

    // Add a superseded event and a correction replacing it to confirm superseded
    // events never appear in Ask evidence.
    await t.run(async (ctx) => {
      const oldEventId = await ctx.db.insert('v3MatterEvents', {
        matterId: seeded.matterId,
        matterKey: seeded.matterKey,
        eventKind: 'notice',
        eventDay: '2026-12-10',
        headline: 'Superseded wrong amount $99 million',
        plainSummary: 'Wrong amount $99 million.',
        evidenceDocIds: [seeded.docId],
        citations: [],
        visualBlocks: [],
        sourceBasis: 'official_record',
        writerModel: 'google/gemini-4-neon',
        writerProvider: 'google',
        reviewerModel: 'meta/muse-ember-1.1',
        reviewerProvider: 'openrouter',
        payloadHash: 'p-old',
        evidenceHash: 'e-old',
        reviewAttestationId: seeded.attestationId,
        harnessVersion: 'v3-test',
        publishedAt: Date.now() - 10_000,
      })
      await ctx.db.patch('v3MatterEvents', seeded.eventId, {
        replacesEventId: oldEventId,
        correctionReason: 'Replaced erroneous figure',
      })
    })

    const general = await t.query(internal.ask.v3Retrieve, {
      question: 'What did Lafayette approve for Bayou Vermilion drainage?',
      jurisdictionSlug: 'lafayette-parish',
    })
    expect(general.active).toBe(true)
    expect(general.matters).toHaveLength(1)
    expect(general.matters[0].slug).toBe('lafayette-bayou-drainage')
    // Only the quote verified against the archived document survives.
    expect(general.matters[0].citations.map((c) => c.id)).toEqual(['c-good'])
    // Superseded event is excluded.
    expect(
      general.matters[0].events.some((e) => e.headline.includes('$99 million')),
    ).toBe(false)

    // Single-matter context loads full worker document text cleanly and keeps
    // each archived document separate.
    const single = await t.query(internal.ask.v3MatterContext, {
      slug: 'lafayette-bayou-drainage',
    })
    expect(single).not.toBeNull()
    expect(single!.recordText).toContain(verifiedQuote)
    expect(single!.documents).toHaveLength(1)
    expect(single!.documents[0].docId).toBe(seeded.docId)
    expect(single!.matter.citations.map((c) => c.id)).toEqual(['c-good'])
  })

  test('v3MatterContext and v3Retrieve(matterSlug) return inactive/null when rolled back to v2', async () => {
    const t = setup()
    await setReaderMode(t, 'v3')
    const quote = 'Council adopted a $2 million drainage repair.'
    await seedV3Matter(t, {
      slug: 'lafayette-rollback-matter',
      title: 'Lafayette approves $2 million drainage repair',
      plainSummary: 'Adopted $2 million drainage repair.',
      state: 'outcome_verified',
      docText: `[[Page 1]]\n${quote}`,
      citations: [{ id: 'c1', quote, locator: 'Page 1' }],
    })

    await setReaderMode(t, 'v2')
    const single = await t.query(internal.ask.v3MatterContext, {
      slug: 'lafayette-rollback-matter',
    })
    expect(single).toBeNull()

    const generalMatter = await t.query(internal.ask.v3Retrieve, {
      question: 'What happened with drainage?',
      matterSlug: 'lafayette-rollback-matter',
    })
    expect(generalMatter.active).toBe(false)
    expect(generalMatter.matters).toEqual([])
  })

  test('resolves renamed or legacy slugs via v3LegacyRedirects and filters tracker matters cleanly', async () => {
    const t = setup()
    await setReaderMode(t, 'v3')
    const quote = 'Council scheduled a hearing on $3.5 million road repairs.'
    const seeded = await seedV3Matter(t, {
      slug: 'ebr-road-repairs-2026',
      bodySlug: 'ebr-metro-council',
      jurisdictionSlug: 'east-baton-rouge-parish',
      title: 'East Baton Rouge considers $3.5 million road repairs',
      plainSummary: 'Hearing scheduled for road repairs.',
      state: 'upcoming',
      scheduledDay: '2026-12-28',
      trackerSlugs: ['baton-rouge-roads'],
      docText: `[[Page 1]]\n${quote}`,
      citations: [{ id: 'c1', quote, locator: 'Page 1' }],
    })

    await t.run(async (ctx) => {
      await ctx.db.insert('v3LegacyRedirects', {
        legacySlug: 'old-ebr-road-receipt',
        matterSlug: 'ebr-road-repairs-2026',
        matterKey: seeded.matterKey,
        createdAt: Date.now(),
      })
    })

    const redirected = await t.query(internal.ask.v3MatterContext, {
      slug: 'old-ebr-road-receipt',
    })
    expect(redirected?.matter.slug).toBe('ebr-road-repairs-2026')

    const tracker = await t.query(internal.ask.v3TrackerContext, {
      slug: 'baton-rouge-roads',
    })
    expect(tracker.active).toBe(true)
    expect(tracker.found).toBe(true)
    expect(tracker.matters.map((m) => m.slug)).toEqual(['ebr-road-repairs-2026'])
  })

  test('retrieves archive-only server-verified V3 documents (status fetched) in Ask even with zero v3Matters rows, while skipping unverified worker docs', async () => {
    const t = setup()
    await setReaderMode(t, 'v3')

    const { sourceId } = await t.run(async (ctx) => {
      const id = await ctx.db.insert('sources', {
        slug: 'ouachita-west-monroe',
        name: 'City of West Monroe Board of Aldermen',
        jurisdictionSlug: 'ouachita-parish',
        category: 'parish',
        rootUrl: 'https://www.westmonroe.com/agendas',
        allowedHosts: ['www.westmonroe.com'],
        adapterType: 'html',
        cadenceHours: 24,
        status: 'active',
      })
      return { sourceId: id }
    })

    // Seed an archive-only V3 server-verified document (status: 'fetched', no v3Matters)
    await t.run(async (ctx) => {
      const verifiedDocId = await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: 'https://www.westmonroe.com/files/agenda-2026-09-15.pdf',
        title: 'West Monroe Board of Aldermen Agenda - Sept. 15, 2026',
        contentHash: 'hash-grapple-verified',
        extractedText:
          '[[Page 1]]\nOrdinance authorizing agreement with the state for $225,000 under Act 961 for a replacement grapple truck for Public Works.',
        extractedTextTruncated: false,
        publishedDate: '2026-09-15',
        fetchedAt: Date.now(),
        status: 'fetched',
      })
      await ctx.db.insert('v3DocumentMeta', {
        sourceDocumentId: verifiedDocId,
        bodySlug: 'ouachita-west-monroe',
        jurisdictionSlug: 'ouachita-parish',
        docKind: 'agenda',
        provenance: 'server_verified',
        url: 'https://www.westmonroe.com/files/agenda-2026-09-15.pdf',
        archivedAt: Date.now(),
      })

      // Seed an unverified worker-supplied fetched doc that MUST NOT leak into Ask
      const unverifiedDocId = await ctx.db.insert('sourceDocuments', {
        sourceId,
        url: 'https://www.westmonroe.com/files/unverified-grapple.pdf',
        title: 'Unverified Grapple Note',
        contentHash: 'hash-grapple-unverified',
        extractedText:
          '[[Page 1]]\nUnverified claim about a $999,000 grapple truck.',
        extractedTextTruncated: false,
        publishedDate: '2026-09-15',
        fetchedAt: Date.now(),
        status: 'fetched',
      })
      await ctx.db.insert('v3DocumentMeta', {
        sourceDocumentId: unverifiedDocId,
        bodySlug: 'ouachita-west-monroe',
        jurisdictionSlug: 'ouachita-parish',
        docKind: 'agenda',
        provenance: 'worker_supplied',
        url: 'https://www.westmonroe.com/files/unverified-grapple.pdf',
        archivedAt: Date.now(),
      })
    })

    const res = await t.query(internal.ask.v3Retrieve, {
      question: 'What did West Monroe propose for a grapple truck?',
      jurisdictionSlug: 'ouachita-parish',
    })
    expect(res.active).toBe(true)
    expect(res.matters).toEqual([])
    expect(res.archivedDocs).toHaveLength(1)
    expect(res.archivedDocs[0].title).toBe(
      'West Monroe Board of Aldermen Agenda - Sept. 15, 2026',
    )
    expect(res.archivedDocs[0].excerpt).toContain('grapple truck')
  })
})
