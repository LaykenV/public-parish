import { Link, useNavigate } from '@tanstack/react-router'
import { usePaginatedQuery, useQuery } from 'convex/react'
import { useLayoutEffect, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type {
  JurisdictionSlug,
  ReceiptCategory,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { ExternalLink } from '../../components/external-link'
import { EntryPlaceholders, ReceiptEntry } from '../../components/receipt-entry'
import { Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import {
  PLACES,
  PLACE_LABELS,
  PLACE_SHORT,
  describeTracked,
} from '../../lib/labels'
import { LouisianaRelief } from './louisiana-relief'
import { summarize } from './overview'
import type { Overview } from './overview'
import { TopicStrip } from './topic-strip'
import { useCenterPressed } from './use-center-pressed'

const PAGE_SIZE = 6

// Below this width the map stacks over the page, as `lg:` does.
const STACKED = '(max-width: 1023.98px)'

const PLACE_PILLS: Array<{
  label: string
  place: JurisdictionSlug | undefined
}> = [
  { label: 'All Louisiana', place: undefined },
  ...PLACES.map((place) => ({ label: PLACE_SHORT[place], place })),
]

export function HomePage({
  place,
  topic,
}: {
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
}) {
  const navigate = useNavigate({ from: '/' })
  const receipts = useRef<HTMLDivElement>(null)
  const pillRow = useRef<HTMLDivElement>(null)
  useCenterPressed(pillRow, place)
  // Picking a place hides or shows the trackers above the pills. The pill
  // row is held where the reader pressed it, so the page does not jump.
  const held = useRef<number | undefined>(undefined)
  // A map pin sits above the receipts. On a phone they are below the fold,
  // so a pin brings them up.
  const reveal = useRef(false)
  useLayoutEffect(() => {
    const top = held.current
    held.current = undefined
    if (top !== undefined && pillRow.current) {
      window.scrollBy({
        top: pillRow.current.getBoundingClientRect().top - top,
        behavior: 'instant',
      })
    }
    if (!reveal.current) return
    reveal.current = false
    if (!place || !window.matchMedia(STACKED).matches) return
    receipts.current?.scrollIntoView({
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
      block: 'start',
    })
  }, [place])
  const overview = useQuery(api.receipts.public.overview)
  const summary = overview ? summarize(overview, place) : undefined
  // A topic with nothing in this place is dropped, so the feed is never
  // filtered by a chip the reader cannot see.
  const activeTopic =
    topic && summary && !summary.categories.some((c) => c.category === topic)
      ? undefined
      : topic

  const show = (next: {
    place: JurisdictionSlug | undefined
    topic: ReceiptCategory | undefined
  }) =>
    void navigate({
      search: {
        ...(next.place ? { place: next.place } : {}),
        ...(next.topic ? { topic: next.topic } : {}),
      },
      replace: true,
      resetScroll: false,
    })

  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div>
          <h1 className="max-w-[14ch] text-[clamp(2.375rem,10vw,4.25rem)] leading-[1.04] font-[680] tracking-[-0.045em] lg:text-[clamp(3rem,5.2vw,4.25rem)]">
            Understand what Louisiana&rsquo;s government is deciding.
          </h1>
          <p className="lede mt-5 max-w-[36ch]">
            Plain English. Every claim linked to the official PDF. Built by{' '}
            <ExternalLink href="https://www.varholdt.com">
              Layken Varholdt
            </ExternalLink>
            .
          </p>
        </div>
        <div className="mx-auto w-full max-w-[480px] lg:max-w-none">
          <LouisianaRelief
            counts={overview ? receiptsByPlace(overview) : undefined}
            onSelect={(next) => {
              reveal.current = next !== undefined
              show({ place: next, topic: activeTopic })
            }}
            selected={place}
          />
          <p className="text-center text-[13px] text-ink-soft">
            Verified receipts by parish. Tap one to filter.
          </p>
        </div>
      </div>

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
        ref={receipts}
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
        <Feed
          capped={overview?.capped ?? false}
          place={place}
          routine={
            summary
              ? activeTopic
                ? (summary.categories.find((c) => c.category === activeTopic)
                    ?.routine ?? 0)
                : summary.routine
              : undefined
          }
          topic={activeTopic}
        >
          <div
            aria-label="Filter by place"
            className="scroll-row -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
            ref={pillRow}
            role="group"
          >
            {PLACE_PILLS.map((pill) => (
              <button
                aria-pressed={pill.place === place}
                className="pill px-3.5"
                key={pill.label}
                onClick={(event) => {
                  if (pill.place === place) return
                  held.current =
                    event.currentTarget.parentElement?.getBoundingClientRect()
                      .top
                  show({ place: pill.place, topic: activeTopic })
                }}
                type="button"
              >
                {pill.label}
              </button>
            ))}
          </div>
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
              cadence="instant"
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

function receiptsByPlace(overview: Overview) {
  const counts: Partial<Record<JurisdictionSlug, number>> = {}
  for (const place of PLACES) counts[place] = 0
  for (const cell of overview.cells) {
    counts[cell.jurisdictionSlug] =
      (counts[cell.jurisdictionSlug] ?? 0) + cell.receipts
  }
  return counts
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
            <TrackerArt category={tracker.category} slug={tracker.slug} />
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

function Feed({
  place,
  topic,
  routine,
  capped,
  children,
}: {
  place: JurisdictionSlug | undefined
  topic: ReceiptCategory | undefined
  routine: number | undefined
  // The overview hit its read limit, so `routine` may be short. The toggle
  // then always shows, without a count.
  capped: boolean
  // The place and topic filters, between the title and the list.
  children: React.ReactNode
}) {
  const [showRoutine, setShowRoutine] = useState(false)
  const { results, status, loadMore } = usePaginatedQuery(
    api.receipts.public.feed,
    {
      ...(place ? { jurisdictionSlug: place } : {}),
      ...(topic ? { category: topic } : {}),
      minHeat: showRoutine ? 1 : 50,
    },
    { initialNumItems: PAGE_SIZE },
  )
  const hasRoutine = routine !== undefined && routine > 0
  return (
    <Section
      aside={
        showRoutine || hasRoutine || capped ? (
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[15px] text-ink-soft">
            <input
              checked={showRoutine}
              className="size-[18px] accent-violet"
              onChange={(event) => setShowRoutine(event.target.checked)}
              type="checkbox"
            />
            Show routine filings
            {hasRoutine && !capped ? ` (${routine})` : ''}
          </label>
        ) : null
      }
      className=""
      title="Receipts"
    >
      <div className="mb-6">{children}</div>
      {status === 'LoadingFirstPage' ? (
        <EntryPlaceholders />
      ) : results.length === 0 ? (
        <p className="panel px-5 py-8 text-center text-[17px] text-ink-soft">
          {(hasRoutine || capped) && !showRoutine
            ? 'Nothing major here yet. Routine filings are one tap away.'
            : 'No checked receipts here yet.'}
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
