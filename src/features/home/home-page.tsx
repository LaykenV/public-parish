import { Link } from '@tanstack/react-router'
import { usePaginatedQuery, useQuery } from 'convex/react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import {
  PLACES,
  PLACE_LABELS,
  PLACE_SHORT,
  describeTracked,
} from '../../lib/labels'
import type { Overview } from './overview'
import { TopicStrip } from './topic-strip'
import { useHomeFilters } from './use-home-filters'

const PAGE_SIZE = 6

// Everything under the home hero. The hero card picks the place, so this
// page only says which place is showing and offers the way back.
export function HomePage({
  place,
  topic,
}: {
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
}) {
  const { overview, summary, activeTopic, show } = useHomeFilters(place, topic)

  return (
    <>
      {/* With a place picked the trackers step aside, so its receipts sit
          right under the hero card. */}
      {place ? null : (
        <Section
          className="mt-14 sm:mt-20"
          lede="The stories we follow, one official record at a time."
          title="Across Louisiana"
        >
          <TrackerCards overview={overview} />
        </Section>
      )}

      <div
        className={`scroll-mt-4 ${place ? 'mt-8 sm:mt-12' : 'mt-14 sm:mt-20'}`}
        id="receipts"
      >
        {place ? (
          <p className="-mx-4 mb-6 flex flex-wrap items-center justify-between gap-x-3 bg-violet-tint px-4 py-0.5 text-[15px] sm:mx-0 sm:rounded-(--radius-control) sm:pr-2">
            <span className="flex min-h-11 items-center font-[620] text-violet-deep">
              Showing{' '}
              {place === 'louisiana'
                ? 'statewide receipts'
                : PLACE_LABELS[place]}
            </span>
            <button
              className="link-quiet text-violet-deep decoration-violet-line hover:text-violet-deep hover:decoration-current sm:px-2"
              onClick={() => show({ place: undefined, topic: activeTopic })}
              type="button"
            >
              Show all Louisiana
            </button>
          </p>
        ) : null}
        <Feed place={place} topic={activeTopic}>
          <TopicStrip
            onTopic={(next) => show({ place, topic: next })}
            summary={summary}
            topic={activeTopic}
          />
        </Feed>
      </div>

      <section className="panel-violet mt-14 px-5 py-10 sm:mt-20 sm:px-10 sm:py-14">
        <div className="mx-auto max-w-[520px] text-center">
          <h2 className="title-section">
            Get an email when something big drops
            {place && place !== 'louisiana'
              ? ` in ${PLACE_SHORT[place]}`
              : ' in your parish'}
            .
          </h2>
          <div className="mt-6 text-left">
            {/* All Louisiana follows every place. */}
            <AlertSignup
              allowCadenceChoice
              cadence="both"
              targets={(place ? [place] : PLACES).map((slug) => ({
                targetType: 'jurisdiction',
                targetKey: slug,
              }))}
            />
          </div>
        </div>
      </section>
    </>
  )
}

function TrackerCards({ overview }: { overview: Overview | undefined }) {
  const trackers = useQuery(api.trackers.featured)
  const rail =
    'scroll-row -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-3'
  if (trackers === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading trackers" className={rail}>
        {Array.from({ length: 3 }, (_, index) => (
          <div
            className="skeleton aspect-[4/3] w-[78vw] max-w-[320px] flex-none sm:w-auto sm:max-w-none"
            key={index}
          />
        ))}
      </div>
    )
  }
  return (
    <div className={rail}>
      {trackers.map((tracker) => {
        const tracked = describeTracked(
          overview?.trackers.find((entry) => entry.trackerId === tracker._id),
        )
        return (
          <Link
            className="card card-link press flex w-[78vw] max-w-[320px] flex-none snap-start flex-col overflow-hidden sm:w-auto sm:max-w-none"
            key={tracker._id}
            params={{ slug: tracker.slug }}
            to="/tracker/$slug"
          >
            <TrackerArt
              category={tracker.category}
              coverUrl={tracker.coverUrl}
              slug={tracker.slug}
            />
            <span className="flex flex-1 flex-col items-start gap-3 p-5">
              <span className="text-[18px] leading-[1.3] font-[650] tracking-[-0.02em]">
                {tracker.title}
              </span>
              {/* Nothing shows while the counts load, so a tracker with
                  receipts never flashes "Monitoring". */}
              {overview === undefined ? null : tracked ? (
                <span className="chip chip-violet mt-auto">
                  {tracked}
                  {overview.capped ? ' or more' : ''}
                </span>
              ) : overview.capped ? null : (
                <span className="chip mt-auto">
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-verified"
                  />
                  Monitoring
                </span>
              )}
            </span>
          </Link>
        )
      })}
    </div>
  )
}

// Every verified receipt, hottest first. Major ones carry a highlight, and
// routine filings follow below them.
function Feed({
  place,
  topic,
  children,
}: {
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
  // The topic filter, between the title and the list.
  children: React.ReactNode
}) {
  const { results, status, loadMore } = usePaginatedQuery(
    api.receipts.public.feed,
    {
      ...(place ? { jurisdictionSlug: place } : {}),
      ...(topic ? { category: topic } : {}),
    },
    { initialNumItems: PAGE_SIZE },
  )
  return (
    <Section className="" title="Receipts">
      <div className="mb-6">{children}</div>
      {status === 'LoadingFirstPage' ? (
        <EntryPlaceholders />
      ) : results.length === 0 ? (
        <p className="panel px-5 py-8 text-center text-[17px] text-ink-soft">
          No checked receipts here yet.
        </p>
      ) : (
        <>
          <ul className="grid gap-4 lg:grid-cols-2">
            {results.map((receipt) => (
              <li key={receipt._id}>
                <ReceiptEntry receipt={receipt} />
              </li>
            ))}
          </ul>
          {status === 'Exhausted' ? null : (
            <div className="mt-8 text-center">
              <button
                className="btn btn-secondary w-full sm:w-auto"
                disabled={status === 'LoadingMore'}
                onClick={() => loadMore(PAGE_SIZE)}
                type="button"
              >
                {status === 'LoadingMore' ? 'Loading' : 'Show more receipts'}
              </button>
            </div>
          )}
        </>
      )}
    </Section>
  )
}
