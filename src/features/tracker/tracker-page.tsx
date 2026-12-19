import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { AlertSignup } from '../../components/alert-signup'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { PageTitle } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { trackerDisplay } from '../../../convex/trackerStats'
import { formatCalendarDay, isCalendarDay } from '../../lib/chicago-day'
import { useChicagoDay } from '../../lib/use-chicago-day'
import { PLACE_LABELS } from '../../lib/labels'
import type { PublicReceipt, Tracker } from '../../lib/types'
import { useAsk } from '../ask/ask-provider'
import { MatterCard, getMatterStatusDisplay } from '../v3/matter-card'
import type { V3MatterSummary } from '../v3/v3-types'
import { trackerName } from './tracker-name'

export function TrackerPage({
  slug,
  initial,
}: {
  slug: string
  initial: Tracker | null | undefined
}) {
  const cutover = useQuery(api.v3.public.getCutoverConfig)
  const isV3 = cutover?.readerMode === 'v3'
  const live = useQuery(api.trackers.bySlug, { slug })
  const tracker = live === undefined ? initial : live
  const receipts = useQuery(
    api.receipts.public.byTracker,
    isV3 ? 'skip' : { trackerSlug: slug },
  )
  const matters = useQuery(
    api.v3.public.listMattersByTracker,
    isV3 ? { trackerSlug: slug } : 'skip',
  )
  const today = useChicagoDay()
  const { openAsk } = useAsk()
  const [signup, setSignup] = useState(false)

  if (tracker === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading tracker">
        <div className="skeleton h-6 w-48" />
        <div className="skeleton mt-3 h-10 w-2/3" />
        <div className="skeleton mt-5 aspect-[2.6] w-full rounded-(--radius-card)" />
      </div>
    )
  }
  if (tracker === null) {
    return (
      <>
        <PageTitle>Tracker not found</PageTitle>
        <p className="lede mt-4">
          <Link to="/">
            {isV3 ? 'Browse Louisiana updates' : 'Browse Louisiana receipts'}
          </Link>
        </p>
      </>
    )
  }
  const { statusLabel, next } = trackerDisplay(receipts ?? [], today)
  const nextV3 = isV3
    ? (matters ?? [])
        .filter(
          (matter): matter is V3MatterSummary & { scheduledDay: string } =>
            matter.state === 'upcoming' &&
            isCalendarDay(matter.scheduledDay) &&
            matter.scheduledDay >= today,
        )
        .sort((a, b) => a.scheduledDay.localeCompare(b.scheduledDay))
        .at(0)
    : undefined
  const v3StatusLabel =
    matters === undefined
      ? 'Tracker'
      : matters.length === 0
        ? 'No updates yet'
        : getMatterStatusDisplay({
            state: matters[0].state,
            scheduledDay: matters[0].scheduledDay,
            today,
          }).label
  const archived = tracker.archivedAt !== undefined
  return (
    <article>
      <p className="mb-2 text-[15px] font-medium text-ink-soft">
        {PLACE_LABELS[tracker.jurisdictionSlug]} ·{' '}
        {archived
          ? 'Archived'
          : isV3
            ? v3StatusLabel
            : receipts
              ? statusLabel
              : 'Tracker'}
      </p>
      <PageTitle>{trackerName(tracker)}</PageTitle>
      <TrackerArt
        category={tracker.category}
        className="mt-5 aspect-[2.3]! rounded-(--radius-card) sm:aspect-[3.1]!"
        coverUrl={tracker.coverUrl}
        eager
        priority="high"
        sizes="(max-width: 767px) calc(100vw - 32px), 720px"
        slug={tracker.slug}
      />
      <p className="reading mt-5 text-pretty">{tracker.summaryPlainEnglish}</p>
      {!archived && (isV3 ? nextV3 : next) ? (
        <div className="mt-4">
          <h2 className="text-base font-bold">What’s next</h2>
          <p className="reading mt-1">
            {isV3 && nextV3 ? (
              <Link to="/matter/$slug" params={{ slug: nextV3.slug }}>
                {formatCalendarDay(nextV3.scheduledDay)} · {nextV3.title}
              </Link>
            ) : next ? (
              <Link to="/receipt/$slug" params={{ slug: next.receipt.slug }}>
                {next.deadline.text}
              </Link>
            ) : null}
          </p>
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1">
        <button
          className="btn btn-primary"
          aria-expanded={signup}
          aria-controls="tracker-alerts"
          onClick={() => setSignup(!signup)}
          type="button"
        >
          {signup ? 'Close signup' : 'Get alerts'}
        </button>
        <button
          className="min-h-11 font-semibold text-violet hover:underline"
          onClick={() => openAsk({ trackerSlug: tracker.slug })}
          type="button"
        >
          Ask about this story
        </button>
      </div>
      <section
        aria-labelledby="tracker-alerts-heading"
        className="mt-5"
        hidden={!signup}
        id="tracker-alerts"
      >
        <h2 className="mb-3 text-lg font-semibold" id="tracker-alerts-heading">
          Email me when this story changes
        </h2>
        <AlertSignup
          allowCadenceChoice
          buttonLabel="Send code"
          cadence="both"
          targets={[{ targetType: 'tracker', targetKey: tracker.slug }]}
        />
      </section>
      {isV3 ? (
        <TrackerMatters matters={matters} today={today} />
      ) : (
        <TrackerReceipts tracker={tracker} receipts={receipts} />
      )}
    </article>
  )
}

function TrackerMatters({
  matters,
  today,
}: {
  matters?: ReadonlyArray<V3MatterSummary>
  today: string
}) {
  return (
    <section className="mt-9">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-b border-line pb-3">
        <h2 className="title-section">Latest updates</h2>
        {matters && matters.length > 0 ? (
          <p className="text-[15px] font-medium text-ink-soft">
            {matters.length} {matters.length === 1 ? 'update' : 'updates'}
          </p>
        ) : null}
      </div>
      {matters === undefined ? (
        <EntryPlaceholders className="grid gap-4" count={3} />
      ) : matters.length === 0 ? (
        <p className="reading mt-5 text-ink-soft">
          No updates for this story yet.
        </p>
      ) : (
        <ol>
          {matters.map((matter) => (
            <li key={matter._id}>
              <MatterCard matter={matter} today={today} />
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function TrackerReceipts({
  tracker,
  receipts,
}: {
  tracker: Tracker
  receipts?: PublicReceipt[]
}) {
  const overview = useQuery(api.receipts.public.overview)
  const stats = overview?.trackers.find(
    (entry) => entry.trackerId === tracker._id,
  )
  // The overview can stop counting before reaching older records.
  const suffix = overview?.capped ? '+' : ''
  return (
    <section className="mt-9">
      <div className="flex flex-wrap items-baseline justify-between gap-x-5 gap-y-1 border-b border-line pb-3">
        <h2 className="title-section">Latest receipts</h2>
        {stats && stats.receipts > 0 ? (
          <p className="text-[15px] font-medium text-ink-soft">
            {stats.receipts}
            {suffix} {stats.receipts === 1 && !suffix ? 'receipt' : 'receipts'}
          </p>
        ) : null}
      </div>
      {receipts === undefined ? (
        <EntryPlaceholders className="grid gap-4" count={3} />
      ) : receipts.length === 0 ? (
        <p className="reading mt-5 text-ink-soft">
          No receipts for this story yet.
        </p>
      ) : (
        <ol>
          {receipts.map((receipt) => (
            <li key={receipt._id}>
              <ReceiptEntry receipt={receipt} />
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
