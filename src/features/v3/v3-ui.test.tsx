import { getFunctionName } from 'convex/server'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, test, vi } from 'vitest'

import type { Id } from '../../../convex/_generated/dataModel'
import { AlertSignup } from '../../components/alert-signup'
import { SiteHeader, askOptionsForPath } from '../../components/site-header'
import type { Tracker } from '../../lib/types'
import { FollowingPage } from '../alerts/following-page'
import { ReceiptPage } from '../receipt/receipt-page'
import { TrackerPage } from '../tracker/tracker-page'
import { AwaitingRecordsView } from './awaiting-page'
import { MatterCard, MatterStatusBadge } from './matter-card'
import { MatterDetailView } from './matter-page'
import { NewsroomConsoleView } from './newsroom-console'
import type {
  V3Citation,
  V3MatterDetail,
  V3MatterSummary,
  V3NewsroomStatus,
  V3VisualBlock,
} from './v3-types'
import {
  ActionWindowBlock,
  CitationTray,
  MissingRecordBlock,
  VisualBlock,
  VisualBlockList,
} from './visual-blocks'

const { queryMock, openAskMock, pathnameMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  openAskMock: vi.fn(),
  pathnameMock: vi.fn(() => ''),
}))

vi.mock('convex/react', () => ({
  useQuery: queryMock,
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}))

vi.mock('../../components/alert-signup', { spy: true })
vi.mock('../../components/tracker-art', () => ({ TrackerArt: () => null }))

vi.mock('../ask/ask-provider', () => ({
  useAsk: () => ({ openAsk: openAskMock }),
}))

vi.mock('@tanstack/react-router', () => ({
  useLocation: (opts?: { select?: (loc: { pathname: string }) => unknown }) => {
    const pathname = pathnameMock()
    return opts?.select ? opts.select({ pathname }) : pathname
  },
  useNavigate: () => vi.fn(),
  useRouter: () => ({ navigate: vi.fn() }),
  Link: ({
    children,
    to,
    params,
    hash,
    className,
  }: {
    children: ReactNode
    to: string
    params?: { slug?: string }
    hash?: string
    className?: string
  }) => {
    const href =
      to.replace('$slug', params?.slug ?? '') + (hash ? `#${hash}` : '')
    return (
      <a className={className} href={href}>
        {children}
      </a>
    )
  },
}))

const SAMPLE_CITATIONS: Array<V3Citation> = [
  {
    id: 'cit-money',
    sourceDocumentId: 'doc-1' as Id<'sourceDocuments'>,
    contentHash: 'hash-1',
    quote: 'Total contract value is $14.2 million for parish drainage pumps.',
    locator: 'Page 4',
    url: 'https://www.brla.gov/files/minutes-2026-12.pdf#page=4',
    docKind: 'minutes',
  },
  {
    id: 'cit-video',
    sourceDocumentId: 'doc-2' as Id<'sourceDocuments'>,
    contentHash: 'hash-2',
    quote: 'Motion carries 9 yeas, 2 nays, 1 absent.',
    locator: 'Section 00:14:22',
    url: 'https://www.brla.gov/video/council-2026-12-10',
    docKind: 'video_transcript',
    timestampSec: 862,
  },
  {
    id: 'cit-unsafe',
    sourceDocumentId: 'doc-3' as Id<'sourceDocuments'>,
    contentHash: 'hash-3',
    quote: '<script>alert("xss")</script> Rate rises from $112 to $128.',
    locator: 'Page 2',
    url: 'javascript:alert(1)',
    docKind: 'agenda',
  },
]

const SAMPLE_BLOCKS: Array<V3VisualBlock> = [
  {
    kind: 'money_breakdown',
    title: 'Drainage pump funding',
    items: [
      {
        label: 'Pump station overhaul',
        amountUsd: 14_200_000,
        amountDisplay: '$14.2 million',
        phase: 'awarded',
        citationId: 'cit-money',
      },
      {
        label: 'Parish tax break',
        amountUsd: 2_500_000,
        amountDisplay: '$2.5 million',
        phase: 'tax_break',
        citationId: 'cit-money',
      },
    ],
    note: 'Includes federal matching funds.',
  },
  {
    kind: 'before_after',
    title: 'Monthly residential sewer fee <img src=x onerror=alert(1)>',
    metricLabel: 'Average household bill',
    beforeDisplay: '$42 / mo',
    beforeValue: 42,
    afterDisplay: '$51 / mo',
    afterValue: 51,
    deltaDisplay: '+$9 / mo',
    unit: 'USD',
    citationId: 'cit-unsafe',
  },
  {
    kind: 'vote_breakdown',
    outcome: 'passed',
    yes: 9,
    no: 2,
    abstain: 0,
    absent: 1,
    summary: 'Council approved the drainage bond 9–2 with 1 absent.',
    rollCall: [
      { member: 'Councilmember Adams', vote: 'yes' },
      { member: 'Councilmember Brooks', vote: 'no' },
    ],
    citationId: 'cit-video',
  },
  {
    kind: 'decision_timeline',
    steps: [
      {
        date: '2026-11-12',
        label: 'Introduced at Metro Council',
        status: 'completed',
        citationId: 'cit-money',
      },
      {
        date: '2026-12-10',
        label: 'Public hearing and vote',
        status: 'current',
        citationId: 'cit-video',
      },
      {
        date: '2027-01-08',
        label: 'Signed minutes posted',
        status: 'missing',
      },
    ],
  },
  {
    kind: 'action_window',
    actionLabel: 'Public hearing on drainage bond',
    deadlineDay: '2026-12-20',
    timeDisplay: '4:00 PM Central',
    location: 'City Hall Room 348, Baton Rouge',
    howToParticipate: 'Sign a speaker card at the clerk table before 4:00 PM.',
    citationId: 'cit-money',
  },
  {
    kind: 'impact_map',
    title: 'Corridors and parishes named in the ordinance',
    areas: [
      {
        label: 'Ward Creek Basin',
        jurisdictionSlug: 'east-baton-rouge-parish',
        detail: 'Pump station upgrades along Bluebonnet.',
      },
      {
        label: 'Amite River Diversion',
        jurisdictionSlug: 'ascension-parish',
      },
    ],
    citationId: 'cit-money',
  },
  {
    kind: 'missing_record',
    expectedRecord: 'Signed minutes from Dec. 10, 2026 Metro Council meeting',
    checkedSources: [
      {
        name: 'EBR Metro Council Minutes Portal',
        url: 'https://www.brla.gov/minutes',
        checkedAt: Date.parse('2026-12-18T15:30:00Z'),
      },
      {
        name: 'Clerk Email Bulletin',
        checkedAt: Date.parse('2026-12-18T16:00:00Z'),
      },
    ],
    nextCheckDay: '2026-12-22',
    publicRecordsDraftReady: true,
  },
]

const BASE_MATTER: V3MatterSummary = {
  _id: 'matter-1' as Id<'v3Matters'>,
  matterKey: 'ebr:co-042-2026',
  slug: 'ebr-drainage-bond',
  bodySlug: 'ebr-metro-council',
  jurisdictionSlug: 'east-baton-rouge-parish',
  category: 'coastal_infra',
  title: 'East Baton Rouge approves $14.2 million drainage pump contract',
  plainSummary:
    'The Metro Council voted to award a drainage contract covering Ward Creek.',
  state: 'outcome_verified',
  anchorType: 'ordinance',
  anchorValue: 'CO-042-2026',
  scheduledDay: '2026-12-10',
  expectedOutcomeByDay: '2026-12-17',
  latestEventId: 'ev-2' as Id<'v3MatterEvents'>,
  latestEventDay: '2026-12-10',
  sourceBasis: 'meeting_video',
  priorityScore: 88,
  priorityRationale: 'Major drainage capital spending',
  alertEligible: true,
  checkedSources: [
    {
      name: 'EBR Metro Council Minutes Portal',
      url: 'https://www.brla.gov/minutes',
      checkedAt: Date.parse('2026-12-18T15:30:00Z'),
    },
  ],
  lastCheckedAt: Date.parse('2026-12-18T15:30:00Z'),
  nextCheckAt: Date.parse('2026-12-19T15:30:00Z'),
  trackerSlugs: [],
  legacyReceiptSlugs: ['old-ebr-drainage'],
  harnessVersion: 'v3.0.0',
  updatedAt: Date.parse('2026-12-18T15:30:00Z'),
}

afterEach(() => {
  queryMock.mockReset()
  openAskMock.mockReset()
  pathnameMock.mockReset()
  pathnameMock.mockReturnValue('')
  vi.mocked(AlertSignup).mockClear()
})

describe('V3 typed visual blocks', () => {
  test('renders all 7 visual blocks cleanly with citation links and escapes raw HTML & unsafe URLs', () => {
    const html = renderToStaticMarkup(
      <VisualBlockList
        blocks={SAMPLE_BLOCKS}
        citations={SAMPLE_CITATIONS}
        initialCitationId="cit-video"
        today="2026-12-18"
      />,
    )

    // All 7 blocks present
    expect(html).toContain('data-visual-block="money_breakdown"')
    expect(html).toContain('data-visual-block="before_after"')
    expect(html).toContain('data-visual-block="vote_breakdown"')
    expect(html).toContain('data-visual-block="decision_timeline"')
    expect(html).toContain('data-visual-block="action_window"')
    expect(html).toContain('data-visual-block="impact_map"')
    expect(html).toContain('data-visual-block="missing_record"')

    // Structured values & phase badges
    expect(html).toContain('$14.2 million')
    expect(html).toContain('Awarded')
    expect(html).toContain('Tax break')
    expect(html).toContain('$42 / mo')
    expect(html).toContain('$51 / mo')
    expect(html).toContain('+$9 / mo')
    expect(html).toContain('Councilmember Adams')
    expect(html).toContain('Ward Creek Basin')
    expect(html).toContain('East Baton Rouge Parish')
    expect(html).toContain('Public records request draft prepared')

    // Selected citation drawer shows verbatim quote, locator, docKind badge & official link
    expect(html).toContain('Motion carries 9 yeas, 2 nays, 1 absent.')
    expect(html).toContain('Section 00:14:22')
    expect(html).toContain('Meeting video · minutes pending')
    expect(html).toContain('https://www.brla.gov/video/council-2026-12-10')

    // Zero raw HTML execution and zero javascript: hrefs
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('href="javascript:')
  })

  test('CitationTray displays Official minutes badge and blocks javascript: URLs', () => {
    const html = renderToStaticMarkup(
      <CitationTray citations={SAMPLE_CITATIONS} defaultOpen />,
    )

    expect(html).toContain('Official minutes')
    expect(html).toContain('Meeting video · minutes pending')
    expect(html).toContain('https://www.brla.gov/files/minutes-2026-12.pdf#page=4')
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
    expect(html).not.toContain('href="javascript:')
  })

  test('ActionWindowBlock flips from active callout to neutral past-date notice on Chicago day rollover', () => {
    const block = SAMPLE_BLOCKS.find((b) => b.kind === 'action_window')!

    const activeHtml = renderToStaticMarkup(
      <ActionWindowBlock
        block={block}
        citations={SAMPLE_CITATIONS}
        today="2026-12-20"
      />,
    )
    expect(activeHtml).toContain('data-action-window-state="active"')
    expect(activeHtml).toContain('Public hearing on drainage bond')
    expect(activeHtml).toContain('Sign a speaker card at the clerk table')
    expect(activeHtml).toContain('Dec. 20, 2026')
    expect(activeHtml).not.toContain('Meeting date passed')

    const pastHtml = renderToStaticMarkup(
      <ActionWindowBlock
        block={block}
        citations={SAMPLE_CITATIONS}
        today="2026-12-21"
      />,
    )
    expect(pastHtml).toContain('data-action-window-state="past"')
    expect(pastHtml).toContain(
      'Meeting date passed · Checking for the official result',
    )
    expect(pastHtml).not.toContain('Sign a speaker card at the clerk table')
  })

  test('MissingRecordBlock displays every checked source, URL, timestamp, and next check day', () => {
    const block = SAMPLE_BLOCKS.find((b) => b.kind === 'missing_record')!
    const html = renderToStaticMarkup(<MissingRecordBlock block={block} />)

    expect(html).toContain(
      'Signed minutes from Dec. 10, 2026 Metro Council meeting',
    )
    expect(html).toContain('EBR Metro Council Minutes Portal')
    expect(html).toContain('https://www.brla.gov/minutes')
    expect(html).toContain('Clerk Email Bulletin')
    expect(html).toContain('Dec. 18, 2026')
    expect(html).toContain('Dec. 22, 2026')
    expect(html).toContain('Public records request draft prepared')
  })

  test('VisualBlock standalone dispatcher renders citation link directly when no callback is passed', () => {
    const block = SAMPLE_BLOCKS.find((b) => b.kind === 'impact_map')!
    const html = renderToStaticMarkup(
      <VisualBlock block={block} citations={SAMPLE_CITATIONS} />,
    )
    expect(html).toContain('https://www.brla.gov/files/minutes-2026-12.pdf#page=4')
  })
})

describe('V3 matter status badges, cards, and detail page', () => {
  test('in_committee renders "In committee · No vote date set" and never "Result unverified"', () => {
    const html = renderToStaticMarkup(
      <MatterStatusBadge
        sourceBasis="official_record"
        state="in_committee"
        today="2026-12-18"
      />,
    )
    expect(html).toContain('In committee · No vote date set')
    expect(html).not.toContain('Result unverified')
  })

  test('all matter states map to clear plain-English badges and meeting_video discloses minutes pending', () => {
    const upcomingHtml = renderToStaticMarkup(
      <MatterStatusBadge
        scheduledDay="2026-12-22"
        sourceBasis="official_record"
        state="upcoming"
        today="2026-12-18"
      />,
    )
    expect(upcomingHtml).toContain('Action ahead · Weigh in by Dec. 22, 2026')

    const decidedVideoHtml = renderToStaticMarkup(
      <MatterStatusBadge
        sourceBasis="meeting_video"
        state="outcome_verified"
        today="2026-12-18"
      />,
    )
    expect(decidedVideoHtml).toContain('Decided')
    expect(decidedVideoHtml).toContain(
      'From meeting video · official minutes pending',
    )

    const deferredHtml = renderToStaticMarkup(
      <MatterStatusBadge
        sourceBasis="official_record"
        state="deferred"
        today="2026-12-18"
      />,
    )
    expect(deferredHtml).toContain('Deferred')

    const withdrawnHtml = renderToStaticMarkup(
      <MatterStatusBadge
        sourceBasis="official_record"
        state="withdrawn"
        today="2026-12-18"
      />,
    )
    expect(withdrawnHtml).toContain('Withdrawn')

    const awaitingHtml = renderToStaticMarkup(
      <MatterStatusBadge
        sourceBasis="official_record"
        state="awaiting_record"
        today="2026-12-18"
      />,
    )
    expect(awaitingHtml).toContain('Waiting on official record')

    const missingHtml = renderToStaticMarkup(
      <MatterStatusBadge
        sourceBasis="official_record"
        state="record_missing"
        today="2026-12-18"
      />,
    )
    expect(missingHtml).toContain('Official record missing')
  })

  test('MatterCard links to /matter/$slug and renders meeting video disclosure & preview block', () => {
    const html = renderToStaticMarkup(
      <MatterCard
        bodyName="East Baton Rouge Metro Council"
        matter={BASE_MATTER}
        previewBlock={SAMPLE_BLOCKS[0]}
        today="2026-12-18"
      />,
    )
    expect(html).toContain('href="/matter/ebr-drainage-bond"')
    expect(html).toContain('From meeting video · official minutes pending')
    expect(html).toContain('Ordinance CO-042-2026')
    expect(html).toContain('East Baton Rouge Metro Council')
    expect(html).toContain('$14.2 million')
  })

  test('MatterDetailView renders anchor, meeting video banner, corrections with original evidence, and history', () => {
    const detail: V3MatterDetail = {
      matter: { ...BASE_MATTER, state: 'awaiting_record' },
      body: {
        _id: 'body-1' as Id<'v3Bodies'>,
        slug: 'ebr-metro-council',
        name: 'East Baton Rouge Metro Council',
        jurisdictionSlug: 'east-baton-rouge-parish',
        category: 'parish',
        urls: ['https://www.brla.gov/council'],
        outcomeSources: [
          {
            label: 'Minutes',
            url: 'https://www.brla.gov/minutes',
            kind: 'minutes',
          },
        ],
        checkIntervalHours: 12,
        expectedMinutesLagDays: 7,
        graceDays: 5,
        status: 'active',
      },
      events: [
        {
          _id: 'ev-1' as Id<'v3MatterEvents'>,
          matterId: BASE_MATTER._id,
          matterKey: BASE_MATTER.matterKey,
          eventKind: 'voted',
          eventDay: '2026-12-10',
          headline: 'Council votes 9-2 in video broadcast',
          plainSummary: 'Initial tally recorded from official meeting video.',
          evidenceDocIds: ['doc-2' as Id<'sourceDocuments'>],
          citations: [SAMPLE_CITATIONS[1]],
          visualBlocks: [SAMPLE_BLOCKS[2]],
          sourceBasis: 'meeting_video',
          writerModel: 'gemini-4-neon',
          writerProvider: 'google',
          reviewerModel: 'muse-ember-1.1',
          reviewerProvider: 'openrouter',
          payloadHash: 'ph-1',
          evidenceHash: 'eh-1',
          reviewAttestationId: 'att-1' as Id<'v3ReviewAttestations'>,
          harnessVersion: 'v3.0.0',
          publishedAt: Date.parse('2026-12-11T12:00:00Z'),
        },
        {
          _id: 'ev-2' as Id<'v3MatterEvents'>,
          matterId: BASE_MATTER._id,
          matterKey: BASE_MATTER.matterKey,
          eventKind: 'adopted',
          eventDay: '2026-12-15',
          headline: 'Signed minutes confirm $14.2 million drainage award',
          plainSummary: 'Written minutes verified the roll call and dollar amount.',
          evidenceDocIds: ['doc-1' as Id<'sourceDocuments'>],
          citations: [SAMPLE_CITATIONS[0]],
          visualBlocks: [SAMPLE_BLOCKS[0]],
          sourceBasis: 'official_record',
          writerModel: 'gemini-4-neon',
          writerProvider: 'google',
          reviewerModel: 'muse-ember-1.1',
          reviewerProvider: 'openrouter',
          payloadHash: 'ph-2',
          evidenceHash: 'eh-2',
          reviewAttestationId: 'att-2' as Id<'v3ReviewAttestations'>,
          harnessVersion: 'v3.0.0',
          publishedAt: Date.parse('2026-12-16T12:00:00Z'),
          replacesEventId: 'ev-1' as Id<'v3MatterEvents'>,
          correctionReason: 'Updated vote tally with signed minutes.',
        },
      ],
      corrections: [
        {
          _id: 'corr-1' as Id<'v3Corrections'>,
          matterId: BASE_MATTER._id,
          matterKey: BASE_MATTER.matterKey,
          previousEventId: 'ev-1' as Id<'v3MatterEvents'>,
          newEventId: 'ev-2' as Id<'v3MatterEvents'>,
          kind: 'video_to_minutes',
          summary: 'Confirmed final 9-2 tally from signed official minutes.',
          createdAt: Date.parse('2026-12-16T12:00:00Z'),
        },
      ],
      linkedTrackers: [],
    }

    const html = renderToStaticMarkup(
      <MatterDetailView data={detail} today="2026-12-18" />,
    )

    expect(html).toContain('Ordinance CO-042-2026')
    expect(html).toContain('data-testid="meeting-video-banner"')
    expect(html).toContain('data-testid="v3-corrections"')
    expect(html).toContain('Updated from official minutes')
    expect(html).toContain('Confirmed final 9-2 tally from signed official minutes.')
    expect(html).toContain('Council votes 9-2 in video broadcast')
    expect(html).toContain('How we got here')
    expect(html).toContain('data-testid="source-checks-box"')
    expect(html).toContain('EBR Metro Council Minutes Portal')
    expect(html).toContain('id="correction"')
    expect(html).toContain('Spot an error or missing record?')
    expect(html).toContain('href="/about#corrections"')
    expect(html).toContain('href="#v3-corrections-heading"')
    expect(html).toContain('View 1 recorded correction')
  })

  test('MatterDetailView hides "How we got here" when a matter only has a single event', () => {
    const singleEventDetail: V3MatterDetail = {
      matter: {
        ...BASE_MATTER,
        state: 'upcoming',
        sourceBasis: 'official_record',
        latestEventId: 'ev-1' as Id<'v3MatterEvents'>,
      },
      body: {
        _id: 'body-1' as Id<'v3Bodies'>,
        slug: 'ebr-metro-council',
        name: 'East Baton Rouge Metro Council',
        jurisdictionSlug: 'east-baton-rouge-parish',
        category: 'parish',
        urls: ['https://www.brla.gov/minutes'],
        outcomeSources: [],
        checkIntervalHours: 24,
        expectedMinutesLagDays: 7,
        graceDays: 3,
        status: 'active',
      },
      events: [
        {
          _id: 'ev-1' as Id<'v3MatterEvents'>,
          matterId: BASE_MATTER._id,
          matterKey: BASE_MATTER.matterKey,
          eventKind: 'hearing_scheduled',
          eventDay: '2026-12-10',
          headline: BASE_MATTER.title,
          plainSummary: BASE_MATTER.plainSummary,
          evidenceDocIds: ['doc-1' as Id<'sourceDocuments'>],
          citations: [SAMPLE_CITATIONS[0]],
          visualBlocks: [],
          sourceBasis: 'official_record',
          writerModel: 'gpt-6.3-astra',
          writerProvider: 'openai',
          reviewerModel: 'meta/muse-ember-1.1',
          reviewerProvider: 'meta',
          payloadHash: 'ph-1',
          evidenceHash: 'eh-1',
          reviewAttestationId: 'att-1' as Id<'v3ReviewAttestations'>,
          harnessVersion: 'v3.0.0',
          publishedAt: Date.parse('2026-12-11T12:00:00Z'),
        },
      ],
      corrections: [],
      linkedTrackers: [],
    }

    const html = renderToStaticMarkup(
      <MatterDetailView data={singleEventDetail} today="2026-12-18" />,
    )

    expect(html).not.toContain('How we got here')
    expect(html).toContain('Official citations and verbatim quotes')
    expect(html).toContain('See all 1 official quote')
  })
})

describe('V3 awaiting page, newsroom console, and legacy redirect', () => {
  test('AwaitingRecordsView shows checked sources and expected minutes window', () => {
    const html = renderToStaticMarkup(
      <AwaitingRecordsView
        awaiting={[{ ...BASE_MATTER, state: 'awaiting_record' }]}
        initialTab="awaiting"
        missing={{ matters: [], failingBodies: [] }}
      />,
    )
    expect(html).toContain('Awaiting official records')
    expect(html).toContain('Missing public records')
    expect(html).toContain('EBR Metro Council Minutes Portal')
    expect(html).toContain('By Dec. 17, 2026')
  })

  test('NewsroomConsoleView renders cutover controls, queue depth, gate logs, and PRR drafts', () => {
    const status: V3NewsroomStatus = {
      queueCounts: {
        queued: { count: 4, capped: false },
        delayed: { count: 1, capped: false },
        leased: { count: 1, capped: false },
        completed: { count: 200, capped: true },
        failed: { count: 2, capped: false },
        dead: { count: 0, capped: false },
      },
      activeLeases: [
        {
          jobId: 'job-1' as Id<'v3WorkQueue'>,
          jobType: 'hunt_outcome',
          bodySlug: 'ebr-metro-council',
          matterKey: 'ebr:co-042-2026',
          leaseOwner: 'dell-worker-01',
          leaseExpiresAt: Date.parse('2026-12-18T18:00:00Z'),
          attempts: 1,
        },
      ],
      recentGateLogs: [
        {
          _id: 'log-1' as Id<'v3GateLogs'>,
          matterKey: 'ebr:co-042-2026',
          payloadHash: 'ph-x',
          outcome: 'rejected',
          reasons: ['Citation quote not found verbatim in stored source text'],
          writerModel: 'gemini-4-neon',
          reviewerModel: 'muse-ember-1.1',
          harnessVersion: 'v3.0.0',
          createdAt: Date.parse('2026-12-18T17:00:00Z'),
        },
      ],
      cutoverConfig: {
        readerMode: 'v2',
        alertsMode: 'paused',
        updatedAt: Date.parse('2026-12-18T12:00:00Z'),
      },
      publicRecordsDrafts: [
        {
          _id: 'prr-1' as Id<'v3PublicRecordsDrafts'>,
          matterId: BASE_MATTER._id,
          matterKey: 'ebr:co-042-2026',
          bodySlug: 'ebr-metro-council',
          recipientName: 'East Baton Rouge Parish Clerk of Council',
          subject: 'Louisiana Public Records Request — Dec. 10, 2026 Minutes',
          bodyText:
            'Pursuant to La. R.S. 44:1 et seq., please provide the official minutes.',
          status: 'draft',
          createdAt: Date.parse('2026-12-18T16:00:00Z'),
          updatedAt: Date.parse('2026-12-18T16:00:00Z'),
        },
      ],
    }

    const html = renderToStaticMarkup(
      <NewsroomConsoleView
        now={Date.parse('2026-12-18T17:30:00Z')}
        status={status}
      />,
    )

    expect(html).toContain('V3 Cutover Control')
    expect(html).toContain(
      'Switch Reader Mode to V3 before enabling V3 alerts',
    )
    expect(html).toMatch(/disabled=""[^>]*name="v3-alerts-mode"[^>]*value="v3_live"|name="v3-alerts-mode"[^>]*value="v3_live"[^>]*disabled=""/)
    expect(html).toContain('200+')
    expect(html).toContain('dell-worker-01')
    expect(html).toContain('Rejected')
    expect(html).toContain(
      'Citation quote not found verbatim in stored source text',
    )
    expect(html).toContain('East Baton Rouge Parish Clerk of Council')
    expect(html).toContain('Copy draft')
  })

  test('ReceiptPage seamlessly links/redirects to /matter/$slug when V3 cutover is active and a redirect exists', () => {
    queryMock.mockImplementation((ref: Parameters<typeof getFunctionName>[0]) => {
      const name = getFunctionName(ref)
      if (name === 'v3/public:getCutoverConfig') {
        return { readerMode: 'v3', alertsMode: 'paused', updatedAt: 100 }
      }
      if (name === 'v3/public:resolveLegacyReceiptSlug') {
        return { matterSlug: 'ebr-drainage-bond', matterKey: 'ebr:co-042-2026' }
      }
      return undefined
    })

    const html = renderToStaticMarkup(
      <ReceiptPage initial={null} slug="old-ebr-drainage" />,
    )

    expect(html).toContain('data-testid="v3-legacy-redirect"')
    expect(html).toContain('href="/matter/ebr-drainage-bond"')
  })
})

describe('V3 trackers, following, navigation, and matter page actions', () => {
  test('TrackerPage in V3 mode renders MatterCards, update count, earliest upcoming What’s next, and skips V2 receipts query', () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.parse('2026-12-18T18:00:00Z'))
    try {
      const tracker: Tracker = {
        _id: 'tracker-1' as Id<'trackers'>,
        _creationTime: 0,
        slug: 'louisiana-coastal-drainage-spending',
        title: 'Coastal and drainage spending',
        jurisdictionSlug: 'louisiana',
        category: 'coastal_infra',
        summaryPlainEnglish: 'Tracks coastal and drainage spending in Louisiana.',
        updatedAt: Date.parse('2026-12-18T12:00:00Z'),
      }

      const upcomingLater: V3MatterSummary = {
        ...BASE_MATTER,
        _id: 'matter-2' as Id<'v3Matters'>,
        matterKey: 'ebr:co-099-2026',
        slug: 'later-drainage-hearing',
        title: 'Parish drainage hearing set for December 28',
        state: 'upcoming',
        scheduledDay: '2026-12-28',
        latestEventDay: '2026-12-18',
        trackerSlugs: [tracker.slug],
      }
      const upcomingSoon: V3MatterSummary = {
        ...BASE_MATTER,
        _id: 'matter-3' as Id<'v3Matters'>,
        matterKey: 'ebr:co-050-2026',
        slug: 'sooner-drainage-hearing',
        title: 'Metro Council vote on Ward Creek pumps',
        state: 'upcoming',
        scheduledDay: '2026-12-21',
        latestEventDay: '2026-12-17',
        trackerSlugs: [tracker.slug],
      }

      const seenCalls: Array<{ name: string; args: unknown }> = []
      queryMock.mockImplementation(
        (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
          const name = getFunctionName(ref)
          seenCalls.push({ name, args })
          if (name === 'v3/public:getCutoverConfig') {
            return { readerMode: 'v3', alertsMode: 'v3_live', updatedAt: 100 }
          }
          if (name === 'trackers:bySlug') {
            return tracker
          }
          if (name === 'v3/public:listMattersByTracker') {
            return [upcomingLater, upcomingSoon]
          }
          return undefined
        },
      )

      const html = renderToStaticMarkup(
        <TrackerPage initial={tracker} slug={tracker.slug} />,
      )

      expect(
        seenCalls.find((c) => c.name === 'receipts/public:byTracker')?.args,
      ).toBe('skip')
      expect(
        seenCalls.some((c) => c.name === 'receipts/public:overview'),
      ).toBe(false)
      expect(
        seenCalls.find((c) => c.name === 'v3/public:listMattersByTracker')
          ?.args,
      ).toEqual({ trackerSlug: tracker.slug })

      expect(html).toContain('Latest updates')
      expect(html).toContain('2 updates')
      expect(html).toContain('href="/matter/later-drainage-hearing"')
      expect(html).toContain('href="/matter/sooner-drainage-hearing"')
      // What's next picks the earliest upcoming scheduledDay >= today without an em dash
      expect(html).toContain('What’s next')
      expect(html).toContain(
        '<a href="/matter/sooner-drainage-hearing">Dec. 21, 2026 · Metro Council vote on Ward Creek pumps</a>',
      )
      expect(html).not.toContain('—')
      expect(html).toContain('Get alerts')
      expect(html).toContain('Ask about this story')
    } finally {
      vi.useRealTimers()
    }
  })

  test('FollowingPage in V3 mode uses listCoveredJurisdictions, skips V2 overview/alertsEnabled, and reflects alertsMode', () => {
    const runRender = (
      alertsMode: 'paused' | 'v3_live',
      place: 'east-baton-rouge-parish' | 'caddo-parish' | 'all',
    ) => {
      const seenCalls: Array<{ name: string; args: unknown }> = []
      queryMock.mockImplementation(
        (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
          const name = getFunctionName(ref)
          seenCalls.push({ name, args })
          if (name === 'v3/public:getCutoverConfig') {
            return { readerMode: 'v3', alertsMode, updatedAt: 100 }
          }
          if (name === 'trackers:featured') {
            return []
          }
          if (name === 'v3/public:listCoveredJurisdictions') {
            return ['east-baton-rouge-parish', 'orleans-parish']
          }
          return undefined
        },
      )
      const html = renderToStaticMarkup(
        <FollowingPage
          place={place === 'all' ? undefined : place}
          tracker={undefined}
        />,
      )
      return { html, seenCalls }
    }

    // Uncovered parish in paused V3 alerts mode
    const paused = runRender('paused', 'caddo-parish')
    expect(
      paused.seenCalls.find((c) => c.name === 'receipts/public:overview')?.args,
    ).toBe('skip')
    expect(
      paused.seenCalls.find((c) => c.name === 'email/matterPublic:alertsEnabled')
        ?.args,
    ).toBe('skip')
    expect(
      paused.seenCalls.find(
        (c) => c.name === 'v3/public:listCoveredJurisdictions',
      )?.args,
    ).toEqual({})
    expect(paused.html).toContain(
      'No records yet. Alerts start when we add this parish.',
    )
    expect(paused.html).toContain('data-testid="v3-alerts-paused"')
    expect(paused.html).not.toContain('Following a question')

    // Covered parish in live V3 alerts mode
    const live = runRender('v3_live', 'east-baton-rouge-parish')
    expect(live.html).not.toContain(
      'No records yet. Alerts start when we add this parish.',
    )
    expect(live.html).not.toContain('data-testid="v3-alerts-paused"')
  })

  test('SiteHeader shows Awaiting and hides V2 Saved links when V3 is active, keeps Saved links in V2, and builds matterSlug Ask context', () => {
    queryMock.mockImplementation((ref: Parameters<typeof getFunctionName>[0]) => {
      if (getFunctionName(ref) === 'v3/public:getCutoverConfig') {
        return { readerMode: 'v3', alertsMode: 'paused', updatedAt: 100 }
      }
      return undefined
    })

    const v3Html = renderToStaticMarkup(<SiteHeader />)
    const awaitingMatches = v3Html.match(/href="\/awaiting"[^>]*>Awaiting<\/a>/g)
    expect(awaitingMatches).toHaveLength(2)
    expect(v3Html).toContain('All updates')
    expect(v3Html).not.toContain('Saved')
    expect(v3Html).not.toContain('Saved receipts')
    expect(v3Html).not.toContain('Saved updates')

    queryMock.mockImplementation((ref: Parameters<typeof getFunctionName>[0]) => {
      if (getFunctionName(ref) === 'v3/public:getCutoverConfig') {
        return { readerMode: 'v2', alertsMode: 'paused', updatedAt: 100 }
      }
      return undefined
    })
    const v2Html = renderToStaticMarkup(<SiteHeader />)
    expect(v2Html).not.toContain('href="/awaiting"')
    expect(v2Html).toContain('All receipts')
    expect(v2Html).toContain('Saved')
    expect(v2Html).toContain('Saved receipts')

    expect(
      askOptionsForPath('/matter/ebr-drainage-bond', 'east-baton-rouge-parish'),
    ).toEqual({
      place: 'east-baton-rouge-parish',
      receiptSlug: undefined,
      matterSlug: 'ebr-drainage-bond',
      trackerSlug: undefined,
    })
    expect(askOptionsForPath('/receipt/old-receipt', undefined)).toEqual({
      place: undefined,
      receiptSlug: 'old-receipt',
      matterSlug: undefined,
      trackerSlug: undefined,
    })
    expect(
      askOptionsForPath('/tracker/louisiana-utility-bill-hikes', undefined),
    ).toEqual({
      place: undefined,
      receiptSlug: undefined,
      matterSlug: undefined,
      trackerSlug: 'louisiana-utility-bill-hikes',
    })
  })

  test('MatterDetailView renders Ask button, #correction anchor, and only verified linkedTrackers in pills and AlertSignup targets', () => {
    const detail: V3MatterDetail = {
      matter: {
        ...BASE_MATTER,
        trackerSlugs: [
          'louisiana-coastal-drainage-spending',
          'unverified-ai-suggested-slug',
          'ebr-ward-creek-pumps',
        ],
      },
      body: null,
      events: [],
      corrections: [],
      linkedTrackers: [
        {
          slug: 'louisiana-coastal-drainage-spending',
          title: 'Coastal and drainage spending',
        },
        {
          slug: 'ebr-ward-creek-pumps',
          title: 'Ward Creek pump upgrades',
        },
      ],
    }

    const html = renderToStaticMarkup(
      <MatterDetailView data={detail} today="2026-12-18" />,
    )

    expect(html).toContain('data-testid="matter-ask-button"')
    expect(html).toContain('Ask about this record')
    expect(html).toContain('data-testid="matter-alerts-toggle"')
    expect(html).toContain('aria-controls="matter-alerts"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('Get alerts')
    expect(html).toContain('id="matter-alerts"')
    expect(html).toContain('id="correction"')
    expect(html).toContain('Spot an error or missing record?')
    expect(html).toContain('href="/about#corrections"')
    expect(html).not.toContain('href="#v3-corrections-heading"')

    expect(html).toContain('data-testid="matter-trackers"')
    expect(html).toContain('href="/tracker/louisiana-coastal-drainage-spending"')
    expect(html).toContain('Coastal and drainage spending')
    expect(html).toContain('href="/tracker/ebr-ward-creek-pumps"')
    expect(html).toContain('Ward Creek pump upgrades')
    expect(html).not.toContain('unverified-ai-suggested-slug')

    const [signupProps] = vi.mocked(AlertSignup).mock.calls[0]
    expect(signupProps.targets).toEqual([
      { targetType: 'jurisdiction', targetKey: 'east-baton-rouge-parish' },
      {
        targetType: 'tracker',
        targetKey: 'louisiana-coastal-drainage-spending',
      },
      { targetType: 'tracker', targetKey: 'ebr-ward-creek-pumps' },
    ])
    expect(signupProps.allowCadenceChoice).toBe(true)

    // Older mock fixtures without linkedTrackers gracefully render no unverified tracker pills or follow targets
    vi.mocked(AlertSignup).mockClear()
    const legacyFixture: Omit<V3MatterDetail, 'linkedTrackers'> = {
      matter: {
        ...BASE_MATTER,
        trackerSlugs: ['unverified-ai-suggested-slug'],
      },
      body: null,
      events: [],
      corrections: [],
    }
    const legacyHtml = renderToStaticMarkup(
      <MatterDetailView data={legacyFixture} today="2026-12-18" />,
    )
    expect(legacyHtml).not.toContain('data-testid="matter-trackers"')
    expect(legacyHtml).not.toContain('unverified-ai-suggested-slug')
    const [legacySignupProps] = vi.mocked(AlertSignup).mock.calls[0]
    expect(legacySignupProps.targets).toEqual([
      { targetType: 'jurisdiction', targetKey: 'east-baton-rouge-parish' },
    ])
  })
})
