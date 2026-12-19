import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type { JurisdictionSlug } from '../../../convex/validators'
import { BackLink } from '../../components/back-link'
import { ExternalLink } from '../../components/external-link'
import { Icon } from '../../components/icon'
import { PageTitle } from '../../components/section'
import { CATEGORY_LABELS, PLACE_LABELS } from '../../lib/labels'
import { MatterStatusBadge } from './matter-card'
import type {
  V3BodySummary,
  V3MatterSummary,
  V3MissingRecordsResult,
} from './v3-types'
import {
  formatAnchor,
  formatBodySlug,
  formatCentralTimestamp,
  formatIsoDay,
} from './v3-types'

export type AwaitingTab = 'awaiting' | 'missing'

export function AwaitingPage({
  place,
  initialTab = 'awaiting',
}: {
  place?: JurisdictionSlug
  initialTab?: AwaitingTab
}) {
  const awaiting = useQuery(api.v3.public.listAwaitingResults, {
    jurisdictionSlug: place,
    limit: 50,
  })
  const missing = useQuery(api.v3.public.listMissingRecords, {
    jurisdictionSlug: place,
    limit: 50,
  })
  const bodies = useQuery(api.v3.public.listBodies, {
    jurisdictionSlug: place,
    limit: 200,
  })

  return (
    <AwaitingRecordsView
      awaiting={awaiting}
      bodies={bodies}
      initialTab={initialTab}
      missing={missing}
      place={place}
    />
  )
}

export function AwaitingRecordsView({
  awaiting,
  missing,
  bodies,
  place,
  initialTab = 'awaiting',
}: {
  awaiting: ReadonlyArray<V3MatterSummary> | undefined
  missing: V3MissingRecordsResult | undefined
  bodies?: ReadonlyArray<V3BodySummary>
  place?: JurisdictionSlug
  initialTab?: AwaitingTab
}) {
  const [tab, setTab] = useState<AwaitingTab>(initialTab)
  const bodyBySlug = new Map((bodies ?? []).map((body) => [body.slug, body]))

  const awaitingCount = awaiting?.length ?? 0
  const missingMatterCount = missing?.matters.length ?? 0
  const failingBodyCount = missing?.failingBodies.length ?? 0
  const missingTotal = missingMatterCount + failingBodyCount

  return (
    <div className="py-2">
      <BackLink />
      <PageTitle>Awaiting results &amp; missing records</PageTitle>
      <p className="lede mt-3 max-w-[64ch]">
        {place
          ? `Meetings and votes in ${PLACE_LABELS[place]} where the date passed and we are still checking official portals for minutes or final orders.`
          : 'Meetings and votes where the date passed and we are still checking official portals for minutes or final orders. We keep these off the main feed until the official outcome is verified.'}
      </p>

      <div
        aria-label="Record status views"
        className="mt-6 flex flex-wrap gap-2"
        role="tablist"
      >
        <button
          aria-selected={tab === 'awaiting'}
          className="pill"
          aria-pressed={tab === 'awaiting'}
          onClick={() => setTab('awaiting')}
          role="tab"
          type="button"
        >
          <span>Awaiting official records</span>
          <span className="sheet-count">{awaitingCount}</span>
        </button>
        <button
          aria-selected={tab === 'missing'}
          className="pill"
          aria-pressed={tab === 'missing'}
          onClick={() => setTab('missing')}
          role="tab"
          type="button"
        >
          <span>Missing public records</span>
          <span className="sheet-count">{missingTotal}</span>
        </button>
      </div>

      {tab === 'awaiting' ? (
        <section
          aria-label="Awaiting official records"
          className="mt-6"
          role="tabpanel"
        >
          {awaiting === undefined ? (
            <AwaitingSkeleton />
          ) : awaiting.length === 0 ? (
            <div className="card p-6">
              <p className="reading font-[600] text-ink">
                No records are currently waiting on official minutes.
              </p>
              <p className="mt-1 text-[15px] text-ink-soft">
                Once a scheduled meeting passes, it moves here automatically
                while we check for minutes or final votes.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {awaiting.map((matter) => (
                <TrackedRecordCard
                  body={bodyBySlug.get(matter.bodySlug)}
                  key={matter._id}
                  matter={matter}
                />
              ))}
            </div>
          )}
        </section>
      ) : (
        <section
          aria-label="Missing public records"
          className="mt-6 space-y-6"
          role="tabpanel"
        >
          {missing === undefined ? (
            <AwaitingSkeleton />
          ) : (
            <>
              {missing.matters.length === 0 &&
              missing.failingBodies.length === 0 ? (
                <div className="card p-6">
                  <p className="reading font-[600] text-ink">
                    No overdue missing public records right now.
                  </p>
                  <p className="mt-1 text-[15px] text-ink-soft">
                    When a governing body misses its normal minutes window and
                    grace period, it is listed here along with every official
                    source we checked.
                  </p>
                </div>
              ) : null}

              {missing.matters.length > 0 ? (
                <div className="space-y-4">
                  <h2 className="title-section">Overdue meeting records</h2>
                  {missing.matters.map((matter) => (
                    <TrackedRecordCard
                      body={bodyBySlug.get(matter.bodySlug)}
                      key={matter._id}
                      matter={matter}
                    />
                  ))}
                </div>
              ) : null}

              {missing.failingBodies.length > 0 ? (
                <div className="space-y-4">
                  <h2 className="title-section">
                    Governing body portals currently failing checks
                  </h2>
                  <div className="grid gap-3">
                    {missing.failingBodies.map((body) => (
                      <FailingBodyCard body={body} key={body._id} />
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>
      )}
    </div>
  )
}

function TrackedRecordCard({
  matter,
  body,
}: {
  matter: V3MatterSummary
  body?: V3BodySummary
}) {
  const place = PLACE_LABELS[matter.jurisdictionSlug]
  const bodyLabel = body?.name ?? formatBodySlug(matter.bodySlug)
  const anchor = formatAnchor(matter.anchorType, matter.anchorValue)
  const scheduled = formatIsoDay(matter.scheduledDay)
  const expectedBy = formatIsoDay(matter.expectedOutcomeByDay)

  return (
    <article
      className={`card p-5 ${
        matter.state === 'record_missing' ? 'border-alert/35' : ''
      }`}
      data-tracked-matter={matter.slug}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <MatterStatusBadge
          scheduledDay={matter.scheduledDay}
          sourceBasis={matter.sourceBasis}
          state={matter.state}
        />
        <span className="chip">{CATEGORY_LABELS[matter.category]}</span>
      </div>

      <p className="receipt-stamp mt-2.5">
        {place} <span>·</span> {bodyLabel}
        {anchor ? (
          <>
            {' '}
            <span>·</span> {anchor}
          </>
        ) : null}
      </p>

      <h3 className="mt-1.5 text-[21px] leading-[1.22] font-[700] tracking-[-0.02em] text-ink">
        <Link
          className="text-inherit no-underline hover:text-violet"
          params={{ slug: matter.slug }}
          to="/matter/$slug"
        >
          {matter.title}
        </Link>
      </h3>

      <p className="mt-1.5 text-[15.5px] leading-[1.5] text-ink-soft">
        {matter.plainSummary}
      </p>

      <dl className="mt-4 grid gap-x-6 gap-y-2 border-t border-line pt-3 text-[14px] sm:grid-cols-2 lg:grid-cols-3">
        {scheduled ? (
          <div>
            <dt className="eyebrow">Meeting / action date</dt>
            <dd className="font-[600] text-ink">{scheduled}</dd>
          </div>
        ) : null}
        <div>
          <dt className="eyebrow">Last checked</dt>
          <dd className="font-[600] text-ink">
            {formatCentralTimestamp(matter.lastCheckedAt)}
          </dd>
        </div>
        {expectedBy ? (
          <div>
            <dt className="eyebrow">Expected minutes window</dt>
            <dd className="font-[600] text-ink">
              By {expectedBy}
              {body ? ` (${body.expectedMinutesLagDays}d typical lag)` : ''}
            </dd>
          </div>
        ) : body ? (
          <div>
            <dt className="eyebrow">Typical minutes window</dt>
            <dd className="font-[600] text-ink">
              Within {body.expectedMinutesLagDays} days
            </dd>
          </div>
        ) : null}
        {matter.nextCheckAt ? (
          <div>
            <dt className="eyebrow">Next automatic check</dt>
            <dd className="font-[600] text-ink">
              {formatCentralTimestamp(matter.nextCheckAt)}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className="mt-4 border-t border-line pt-3">
        <p className="eyebrow">Sources checked ({matter.checkedSources.length})</p>
        {matter.checkedSources.length === 0 ? (
          <p className="mt-1 text-[14px] text-ink-soft">
            Queued for initial check.
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {matter.checkedSources.map((source, idx) => (
              <li
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-[14px]"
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
                <span className="text-[13px] text-ink-soft">
                  {formatCentralTimestamp(source.checkedAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-3">
        <Link
          className="paper-link"
          params={{ slug: matter.slug }}
          to="/matter/$slug"
        >
          Open matter timeline
          <Icon name="go" />
        </Link>
      </div>
    </article>
  )
}

function FailingBodyCard({ body }: { body: V3BodySummary }) {
  return (
    <article className="card border-alert/35 bg-alert-tint/30 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[17px] font-[700] text-ink">{body.name}</h3>
        <span className="chip bg-alert-tint font-[650] text-alert">
          Source check failing
        </span>
      </div>
      <p className="mt-1 text-[14px] text-ink-soft">
        {PLACE_LABELS[body.jurisdictionSlug]} · Typical minutes lag:{' '}
        {body.expectedMinutesLagDays} days
      </p>
      {body.lastError ? (
        <p className="mt-2 text-[14px] font-[550] text-alert">
          {body.lastError}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13.5px] text-ink-soft">
        {body.lastCheckedAt ? (
          <span>Last checked {formatCentralTimestamp(body.lastCheckedAt)}</span>
        ) : null}
        {body.lastSuccessAt ? (
          <span>
            Last succeeded {formatCentralTimestamp(body.lastSuccessAt)}
          </span>
        ) : null}
      </div>
      {body.urls.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-3">
          {body.urls.map((url, idx) => (
            <ExternalLink
              className="paper-link min-h-9 text-[14px]"
              href={url}
              key={`${url}-${idx}`}
            >
              Official portal {body.urls.length > 1 ? idx + 1 : ''}
              <Icon name="arrow" />
            </ExternalLink>
          ))}
        </div>
      ) : null}
    </article>
  )
}

function AwaitingSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading records" className="space-y-4">
      {[0, 1, 2].map((i) => (
        <div className="card p-5" key={i}>
          <div className="skeleton h-6 w-48 rounded-full" />
          <div className="skeleton mt-3 h-7 w-4/5" />
          <div className="skeleton mt-2 h-5 w-2/3" />
        </div>
      ))}
    </div>
  )
}
