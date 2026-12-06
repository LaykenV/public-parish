import { Link, useNavigate } from '@tanstack/react-router'
import { usePaginatedQuery, useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type { JurisdictionSlug } from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { ExternalLink } from '../../components/external-link'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { Section } from '../../components/section'
import { CATEGORY_LABELS, PLACES } from '../../lib/labels'

const PAGE_SIZE = 10

const PLACE_PILLS: Array<{
  label: string
  place: JurisdictionSlug | undefined
}> = [
  { label: 'All Louisiana', place: undefined },
  { label: 'Statewide Money', place: 'louisiana' },
  { label: 'Lafayette', place: 'lafayette-parish' },
  { label: 'Rapides', place: 'rapides-parish' },
  { label: 'East Baton Rouge', place: 'east-baton-rouge-parish' },
]

// One DOM instance of each block. Grid areas move them into two columns
// at 1024px and up.
export function HomePage({ place }: { place: JurisdictionSlug | undefined }) {
  const navigate = useNavigate({ from: '/' })
  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:grid-rows-[auto_auto_auto_auto_1fr] lg:gap-x-12 lg:[grid-template-areas:'hero_hero'_'pills_pills'_'feed_trackers'_'feed_alerts'_'feed_.']">
      <div className="lg:[grid-area:hero]">
        <h1 className="text-[30px] leading-[1.08] font-black tracking-[-0.02em] lg:max-w-[18ch] lg:text-[56px] lg:leading-[1.06]">
          What Louisiana government is actually doing with your money.
        </h1>
        <p className="mt-3 max-w-[42ch] font-serif text-[18px] leading-[1.55] text-ink-soft">
          Plain English. Every claim linked to the official PDF. Built by{' '}
          <ExternalLink href="https://www.varholdt.com">
            Layken Varholdt
          </ExternalLink>
          .
        </p>
      </div>
      <div
        aria-label="Filter by place"
        className="scroll-row -mx-4 mt-6 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 lg:[grid-area:pills]"
        role="group"
      >
        {PLACE_PILLS.map((pill) => (
          <button
            aria-pressed={pill.place === place}
            className="pill"
            key={pill.label}
            onClick={() =>
              void navigate({
                search: pill.place ? { place: pill.place } : {},
                replace: true,
                resetScroll: false,
              })
            }
            type="button"
          >
            {pill.label}
          </button>
        ))}
      </div>
      <Section
        className="mt-6 lg:mt-8 lg:[grid-area:trackers]"
        title="Live trackers"
      >
        <TrackerStrip />
      </Section>
      <Feed place={place} />
      <Section
        className="mt-10 lg:mt-8 lg:[grid-area:alerts]"
        title="Get alerts"
      >
        <p className="mb-3 text-[17px] font-semibold">
          Get an email when something big drops in your parish.
        </p>
        {/* All Louisiana follows every place. */}
        <AlertSignup
          cadence="instant"
          targets={(place ? [place] : PLACES).map((slug) => ({
            targetType: 'jurisdiction',
            targetKey: slug,
          }))}
        />
      </Section>
    </div>
  )
}

function TrackerStrip() {
  const trackers = useQuery(api.trackers.featured)
  if (trackers === undefined) {
    return <div className="h-[92px] w-full bg-rule lg:h-[148px]" />
  }
  // Phones get the title and the total. The category and status show from
  // 1024px, so the first receipt stays on the first screen.
  return (
    <div className="scroll-row -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 sm:-mx-6 sm:scroll-px-6 sm:px-6 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
      {trackers.map((tracker) => (
        <Link
          className="press block w-[240px] flex-none snap-start border-[1.5px] border-ink bg-paper p-3 text-ink no-underline hover:bg-tape lg:w-auto lg:p-4"
          key={tracker._id}
          params={{ slug: tracker.slug }}
          to="/tracker/$slug"
        >
          <span className="label hidden text-ink-soft lg:block">
            {CATEGORY_LABELS[tracker.category]}
          </span>
          <span className="line-clamp-2 text-[17px] leading-[1.2] font-extrabold tracking-[-0.01em] lg:mt-2 lg:text-[18px]">
            {tracker.title}
          </span>
          <span className="figure mt-2 block text-[17px] lg:mt-3">
            {tracker.totalDollarsLabel.startsWith('$') ? (
              <span className="hl">{tracker.totalDollarsLabel}</span>
            ) : (
              tracker.totalDollarsLabel
            )}
          </span>
          <span className="mt-1 hidden text-[15px] text-ink-soft lg:block">
            {tracker.statusLabel}
          </span>
        </Link>
      ))}
    </div>
  )
}

function Feed({ place }: { place: JurisdictionSlug | undefined }) {
  const [showRoutine, setShowRoutine] = useState(false)
  const { results, status, loadMore } = usePaginatedQuery(
    api.receipts.public.feed,
    {
      ...(place ? { jurisdictionSlug: place } : {}),
      minHeat: showRoutine ? 1 : 50,
    },
    { initialNumItems: PAGE_SIZE },
  )
  return (
    <Section
      aside={
        <label className="flex min-h-11 items-center gap-2 text-[15px] font-semibold">
          <input
            checked={showRoutine}
            className="size-5 accent-ink"
            onChange={(event) => setShowRoutine(event.target.checked)}
            type="checkbox"
          />
          Show routine filings
        </label>
      }
      className="mt-8 lg:[grid-area:feed]"
      title="Receipts"
    >
      {status === 'LoadingFirstPage' ? (
        <EntryPlaceholders />
      ) : results.length === 0 ? (
        <p className="reading py-6">
          No checked receipts here yet. Get an email when the first one lands.
        </p>
      ) : (
        <>
          {results.map((receipt) => (
            <ReceiptEntry key={receipt._id} receipt={receipt} />
          ))}
          {status === 'Exhausted' ? null : (
            <button
              className="btn btn-secondary mt-6 w-full sm:w-auto"
              disabled={status === 'LoadingMore'}
              onClick={() => loadMore(PAGE_SIZE)}
              type="button"
            >
              {status === 'LoadingMore' ? 'Loading' : 'Show more receipts'}
            </button>
          )}
        </>
      )}
    </Section>
  )
}
