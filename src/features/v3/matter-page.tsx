import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { AlertSignup } from '../../components/alert-signup'
import { BackLink } from '../../components/back-link'
import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { PageTitle } from '../../components/section'
import { splitHeadline } from '../../lib/format'
import { CATEGORY_LABELS, CONTACT_EMAIL, PLACE_LABELS } from '../../lib/labels'
import type { FollowTarget } from '../../lib/types'
import { useChicagoDay } from '../../lib/use-chicago-day'
import { useAsk } from '../ask/ask-provider'
import { trackerName } from '../tracker/tracker-name'
import { MatterStatusBadge } from './matter-card'
import type {
  V3Correction,
  V3MatterDetail,
  V3MatterEvent,
} from './v3-types'
import {
  CORRECTION_KIND_LABELS,
  EVENT_KIND_LABELS,
  formatAnchor,
  formatBodySlug,
  formatCentralTimestamp,
  formatIsoDay,
} from './v3-types'
import { CitationCard, VisualBlockList } from './visual-blocks'

export function MatterPage({
  slug,
  initial,
}: {
  slug: string
  initial?: V3MatterDetail | null
}) {
  const live = useQuery(api.v3.public.getMatterBySlug, { slug })
  const data = live === undefined ? initial : live

  if (data === undefined) {
    return <MatterPlaceholder />
  }

  if (data === null) {
    return (
      <div className="py-4">
        <BackLink />
        <PageTitle>This record is not here.</PageTitle>
        <p className="lede mt-4">
          We couldn’t find a public matter at this address.{' '}
          <Link to="/">Go to the home page</Link>.
        </p>
      </div>
    )
  }

  return <MatterDetailView data={data} />
}

type MatterDetailData = Omit<V3MatterDetail, 'linkedTrackers'> & {
  linkedTrackers?: V3MatterDetail['linkedTrackers']
}

export function MatterDetailView({
  data,
  today,
}: {
  data: MatterDetailData
  today?: string
}) {
  const { openAsk } = useAsk()
  const [signupOpen, setSignupOpen] = useState(false)
  const liveToday = useChicagoDay()
  const effectiveToday = today ?? liveToday
  const { matter, events, corrections, body } = data
  const linkedTrackers = data.linkedTrackers ?? []

  const latestEvent =
    (matter.latestEventId
      ? events.find((event) => event._id === matter.latestEventId)
      : undefined) ?? events.at(-1)

  const place = PLACE_LABELS[matter.jurisdictionSlug]
  const bodyLabel = body?.name ?? formatBodySlug(matter.bodySlug)
  const anchor = formatAnchor(matter.anchorType, matter.anchorValue)
  const latestDay = formatIsoDay(matter.latestEventDay)
  const alertTargets: Array<FollowTarget> = [
    { targetType: 'jurisdiction', targetKey: matter.jurisdictionSlug },
    ...linkedTrackers.map(
      (tracker): FollowTarget => ({
        targetType: 'tracker',
        targetKey: tracker.slug,
      }),
    ),
  ]
  const alertScopeLabel =
    linkedTrackers.length > 0
      ? `${place} and ${linkedTrackers.length} ${linkedTrackers.length === 1 ? 'tracker' : 'trackers'}`
      : place

  return (
    <article className="paper-receipt">
      <div className="mb-5 flex items-center justify-between [&_.back-link]:mb-0">
        <BackLink />
        <span className="chip">{CATEGORY_LABELS[matter.category]}</span>
      </div>

      <MatterStatusBadge
        scheduledDay={matter.scheduledDay}
        sourceBasis={matter.sourceBasis}
        state={matter.state}
        today={effectiveToday}
      />

      <p className="receipt-stamp mt-3">
        {place} <span>·</span> {bodyLabel}
        {latestDay ? (
          <>
            {' '}
            <span>·</span> {latestDay}
          </>
        ) : null}
        {anchor ? (
          <>
            {' '}
            <span>·</span>{' '}
            <strong className="font-[650] text-ink">{anchor}</strong>
          </>
        ) : null}
      </p>

      <h1 className="receipt-title">
        {splitHeadline(matter.title).map((part, idx) =>
          idx % 2 === 1 ? (
            <span className="text-violet" key={idx}>
              {part}
            </span>
          ) : (
            part
          ),
        )}
      </h1>

      <p className="lede text-ink">{matter.plainSummary}</p>

      <div className="mt-5 flex flex-wrap items-center gap-x-6 gap-y-2">
        <button
          aria-controls="matter-alerts"
          aria-expanded={signupOpen}
          className="btn btn-primary"
          data-testid="matter-alerts-toggle"
          onClick={() => setSignupOpen((open) => !open)}
          type="button"
        >
          {signupOpen ? 'Close signup' : 'Get alerts'}
        </button>
        <button
          className="paper-link min-h-11 font-semibold text-violet hover:underline"
          data-testid="matter-ask-button"
          onClick={() =>
            openAsk({
              matterSlug: matter.slug,
              place: matter.jurisdictionSlug,
            })
          }
          type="button"
        >
          <Icon name="chat" />
          Ask about this record
        </button>
      </div>

      <section
        aria-labelledby="matter-alerts-heading"
        className="mt-5"
        hidden={!signupOpen}
        id="matter-alerts"
      >
        <h2 className="mb-3 text-lg font-semibold" id="matter-alerts-heading">
          Email me when this area or story changes
        </h2>
        <AlertSignup
          allowCadenceChoice
          buttonLabel="Send code"
          cadence="both"
          scopeLabel={alertScopeLabel}
          targets={alertTargets}
        />
      </section>

      {linkedTrackers.length > 0 ? (
        <nav
          aria-label="Related trackers"
          className="mt-4 flex flex-wrap items-center gap-2"
          data-testid="matter-trackers"
        >
          <span className="eyebrow">Trackers:</span>
          {linkedTrackers.map((tracker) => (
            <Link
              className="pill"
              key={tracker.slug}
              params={{ slug: tracker.slug }}
              to="/tracker/$slug"
            >
              {trackerName(tracker)}
            </Link>
          ))}
        </nav>
      ) : null}

      {matter.sourceBasis === 'meeting_video' ? (
        <aside
          aria-label="Meeting video source notice"
          className="mt-5 rounded-[14px] border border-amber/40 bg-amber-tint/55 p-4 text-[15px] leading-[1.55] text-ink"
          data-testid="meeting-video-banner"
        >
          <p className="font-[700] text-amber">
            From meeting video · official minutes pending
          </p>
          <p className="mt-1">
            This update comes from the governing body’s official meeting video
            while written minutes are still pending. Once official minutes are
            published, we verify every detail and log any differences below.
          </p>
        </aside>
      ) : null}

      {corrections.length > 0 ? (
        <CorrectionsBox corrections={corrections} events={events} />
      ) : null}

      {latestEvent ? (
        <section className="mt-7" aria-label="Verified details and evidence">
          <VisualBlockList
            blocks={latestEvent.visualBlocks}
            citations={latestEvent.citations}
            today={effectiveToday}
          />
        </section>
      ) : null}

      {matter.state === 'awaiting_record' ||
      matter.state === 'record_missing' ? (
        <SourceChecksBox
          checkedSources={matter.checkedSources}
          expectedMinutesLagDays={body?.expectedMinutesLagDays}
          expectedOutcomeByDay={matter.expectedOutcomeByDay}
          lastCheckedAt={matter.lastCheckedAt}
          nextCheckAt={matter.nextCheckAt}
          state={matter.state}
        />
      ) : null}

      {events.length > 1 ? (
        <MatterHistory events={events} latestEventId={latestEvent?._id} />
      ) : null}

      <CorrectionFooter correctionCount={corrections.length} />
    </article>
  )
}

function CorrectionsBox({
  corrections,
  events,
}: {
  corrections: ReadonlyArray<V3Correction>
  events: ReadonlyArray<V3MatterEvent>
}) {
  const eventById = new Map(events.map((event) => [event._id, event]))

  return (
    <section
      aria-labelledby="v3-corrections-heading"
      className="my-6 scroll-mt-5 rounded-[14px] border-l-4 border-amber bg-surface p-4 [overflow-wrap:anywhere]"
      data-testid="v3-corrections"
    >
      <h2 className="title-section" id="v3-corrections-heading">
        Corrections &amp; record updates
      </h2>
      <p className="mt-1 text-[14.5px] text-ink-soft">
        Every update keeps the earlier record and its original citations visible
        for auditing.
      </p>

      <ul className="mt-4 space-y-4">
        {corrections.map((correction) => {
          const previous = correction.previousEventId
            ? eventById.get(correction.previousEventId)
            : undefined
          return (
            <li
              className="border-t border-line pt-3 first:border-t-0 first:pt-0"
              key={correction._id}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="chip bg-amber-tint font-[600] text-amber">
                  {CORRECTION_KIND_LABELS[correction.kind]}
                </span>
                <span className="text-[13.5px] text-ink-soft">
                  {formatCentralTimestamp(correction.createdAt)}
                </span>
              </div>
              <p className="reading mt-2 font-[600] text-ink">
                {correction.summary}
              </p>

              {previous ? (
                <details className="mt-2">
                  <summary className="paper-link min-h-9">
                    Original report &amp; evidence ({formatIsoDay(previous.eventDay)})
                    <Icon name="down" />
                  </summary>
                  <div className="mt-2 space-y-3 rounded-[12px] border border-line bg-canvas p-3.5">
                    <p className="text-[15.5px] font-[650] text-ink">
                      {previous.headline}
                    </p>
                    <p className="text-[15px] text-ink-soft">
                      {previous.plainSummary}
                    </p>
                    {previous.citations.map((citation) => (
                      <CitationCard citation={citation} key={citation.id} />
                    ))}
                  </div>
                </details>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function SourceChecksBox({
  state,
  checkedSources,
  lastCheckedAt,
  nextCheckAt,
  expectedOutcomeByDay,
  expectedMinutesLagDays,
}: {
  state: 'awaiting_record' | 'record_missing'
  checkedSources: V3MatterDetail['matter']['checkedSources']
  lastCheckedAt: number
  nextCheckAt?: number
  expectedOutcomeByDay?: string
  expectedMinutesLagDays?: number
}) {
  const isMissing = state === 'record_missing'
  const expectedDay = formatIsoDay(expectedOutcomeByDay)

  return (
    <section
      aria-labelledby="source-checks-heading"
      className={`mt-7 rounded-[14px] border p-5 ${
        isMissing
          ? 'border-alert/35 bg-alert-tint/35'
          : 'border-line bg-surface/65'
      }`}
      data-testid="source-checks-box"
    >
      <h2 className="title-section" id="source-checks-heading">
        {isMissing ? 'Official record check log' : 'Checking for official results'}
      </h2>

      <dl className="mt-3 grid gap-2 text-[15px] sm:grid-cols-2">
        <div>
          <dt className="eyebrow">Last checked</dt>
          <dd className="font-[600] text-ink">
            {formatCentralTimestamp(lastCheckedAt)}
          </dd>
        </div>
        {nextCheckAt ? (
          <div>
            <dt className="eyebrow">Next automatic check</dt>
            <dd className="font-[600] text-ink">
              {formatCentralTimestamp(nextCheckAt)}
            </dd>
          </div>
        ) : null}
        {expectedDay ? (
          <div>
            <dt className="eyebrow">Expected minutes window</dt>
            <dd className="font-[600] text-ink">
              By {expectedDay}
              {expectedMinutesLagDays !== undefined
                ? ` (typical lag: ${expectedMinutesLagDays} days)`
                : ''}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className="mt-4 border-t border-line pt-3">
        <p className="eyebrow">Official sources checked</p>
        {checkedSources.length === 0 ? (
          <p className="mt-1.5 text-[14.5px] text-ink-soft">
            Scheduled for first outcome check.
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {checkedSources.map((source, idx) => (
              <li
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[14.5px]"
                key={`${source.name}-${source.checkedAt}-${idx}`}
              >
                <span className="font-[600] text-ink">
                  {source.url ? (
                    <ExternalLink
                      className="inline-flex items-center gap-1 text-violet"
                      href={source.url}
                    >
                      <span>{source.name}</span>
                      <Icon name="arrow" />
                    </ExternalLink>
                  ) : (
                    source.name
                  )}
                </span>
                <span className="text-[13.5px] text-ink-soft">
                  Checked {formatCentralTimestamp(source.checkedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

function MatterHistory({
  events,
  latestEventId,
}: {
  events: ReadonlyArray<V3MatterEvent>
  latestEventId?: V3MatterEvent['_id']
}) {
  return (
    <section
      aria-labelledby="how-we-got-here"
      className="mt-10 border-t border-line pt-6"
    >
      <h2 className="title-section" id="how-we-got-here">
        How we got here
      </h2>
      <ol className="mt-5 space-y-6">
        {events.map((event) => {
          const day = formatIsoDay(event.eventDay) ?? 'Date not listed'
          const isLatest = event._id === latestEventId
          return (
            <li
              className="relative border-l-2 border-violet-line pl-4 [overflow-wrap:anywhere]"
              key={event._id}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="receipt-stamp">
                  {day} <span>·</span> {EVENT_KIND_LABELS[event.eventKind]}
                </span>
                {isLatest ? (
                  <span className="chip bg-violet-tint text-violet-deep">
                    Latest
                  </span>
                ) : null}
                {event.sourceBasis === 'meeting_video' ? (
                  <span className="chip bg-amber-tint text-amber">
                    Meeting video
                  </span>
                ) : null}
              </div>

              <p className="mt-1.5 text-[17px] font-[650] text-ink">
                {event.headline}
              </p>
              <p className="mt-1 text-[15.5px] leading-[1.55] text-ink-soft">
                {event.plainSummary}
              </p>

              {event.correctionReason ? (
                <p className="mt-1.5 text-[14px] font-[550] text-amber">
                  Update note: {event.correctionReason}
                </p>
              ) : null}

              {event.citations.length > 0 ? (
                <details className="mt-2">
                  <summary className="paper-link min-h-9">
                    See {event.citations.length}{' '}
                    {event.citations.length === 1 ? 'citation' : 'citations'}
                    <Icon name="down" />
                  </summary>
                  <div className="mt-2 grid gap-2.5">
                    {event.citations.map((citation) => (
                      <CitationCard citation={citation} key={citation.id} />
                    ))}
                  </div>
                </details>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

function CorrectionFooter({ correctionCount }: { correctionCount: number }) {
  return (
    <section
      aria-labelledby="matter-correction-heading"
      className="mt-10 scroll-mt-5 border-t border-line pt-6"
      data-testid="matter-correction"
      id="correction"
    >
      <h2 className="title-section" id="matter-correction-heading">
        Spot an error or missing record?
      </h2>
      <p className="reading mt-2 text-ink-soft">
        Check the official source links above. If a number, date, vote or link
        looks wrong, or if newer minutes are out, email{' '}
        <a
          className="font-[600] text-violet underline [overflow-wrap:anywhere]"
          href={`mailto:${CONTACT_EMAIL}`}
        >
          {CONTACT_EMAIL}
        </a>{' '}
        with the record link so we can check it and post a correction.
      </p>
      <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[15px]">
        <Link className="paper-link" hash="corrections" to="/about">
          How corrections work
        </Link>
        {correctionCount > 0 ? (
          <a className="paper-link" href="#v3-corrections-heading">
            View {correctionCount}{' '}
            {correctionCount === 1
              ? 'recorded correction'
              : 'recorded corrections'}
          </a>
        ) : null}
      </p>
    </section>
  )
}

function MatterPlaceholder() {
  return (
    <div aria-busy="true" aria-label="Loading matter">
      <div className="skeleton h-7 w-52 rounded-full" />
      <div className="skeleton mt-5 h-10 w-full" />
      <div className="skeleton mt-2 h-10 w-2/3" />
      <div className="skeleton mt-8 h-52 w-full rounded-(--radius-card)" />
    </div>
  )
}
