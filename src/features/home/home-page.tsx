import { Link } from '@tanstack/react-router'
import { usePaginatedQuery, useQuery } from 'convex/react'
import { useState } from 'react'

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
  ALL_JURISDICTIONS_KEY,
  PLACE_LABELS,
  describeTracked,
  parsePlace,
} from '../../lib/labels'
import { SEEDED_FEATURED } from './featured-trackers'
import type { Overview } from './overview'
import { placeView, trackedParishes } from './parishes'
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
  const live = overview?.places.map((entry) => entry.jurisdictionSlug)
  const view = placeView(place, live, overview?.capped ?? false)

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
        {view === 'feed' ? (
          <Feed place={place} topic={activeTopic}>
            <TopicStrip
              onTopic={(next) => show({ place, topic: next })}
              summary={summary}
              topic={activeTopic}
            />
          </Feed>
        ) : view === 'waiting' ? (
          <Section className="" title="Receipts">
            <EntryPlaceholders />
          </Section>
        ) : null}
      </div>

      {/* A parish with no receipts yet shows the signup in their place. */}
      <AlertsCard
        covered={['louisiana', ...trackedParishes(live)]}
        place={place}
        soon={view === 'soon'}
      />
    </>
  )
}

function TrackerCards({ overview }: { overview: Overview | undefined }) {
  const live = useQuery(api.trackers.featured)
  // Until the live list arrives, draw the seeded trackers, so a phone shows
  // the illustrated cards at once. Live rows replace them by slug.
  const trackers: ReadonlyArray<{
    _id?: string
    slug: string
    title: string
    category: ReceiptCategory
    coverUrl?: string
  }> = live ?? SEEDED_FEATURED
  return (
    <div
      aria-busy={live === undefined || undefined}
      className="scroll-row -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 sm:pb-0 lg:grid-cols-3"
    >
      {trackers.map((tracker, index) => {
        const id = tracker._id
        const tracked = describeTracked(
          id === undefined
            ? undefined
            : overview?.trackers.find((entry) => entry.trackerId === id),
        )
        return (
          <Link
            className="card card-link press flex w-[78vw] max-w-[320px] flex-none snap-start flex-col overflow-hidden sm:w-auto sm:max-w-none"
            key={tracker.slug}
            params={{ slug: tracker.slug }}
            to="/tracker/$slug"
          >
            <TrackerArt
              category={tracker.category}
              coverUrl={tracker.coverUrl}
              eager={index < 3}
              priority={index === 0 ? 'high' : undefined}
              sizes="(max-width: 410px) 78vw, (max-width: 639px) 320px, (max-width: 1023px) 48vw, 362px"
              slug={tracker.slug}
            />
            <span className="flex flex-1 flex-col items-start gap-3 p-5">
              <span className="text-[18px] leading-[1.3] font-[650] tracking-[-0.02em]">
                {tracker.title}
              </span>
              {/* Nothing shows while the counts load, so a tracker with
                  receipts never flashes "Monitoring". Reserve the chip's
                  height so the cards do not shift once counts arrive. */}
              {overview === undefined || id === undefined ? (
                <span aria-hidden="true" className="mt-auto min-h-[26px]" />
              ) : tracked ? (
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

// The alert scope: all Louisiana (one 'all' target), statewide, or one parish.
type AlertScope = JurisdictionSlug | 'all'

function scopeLabel(scope: AlertScope): string {
  return scope === 'all' ? 'All Louisiana' : PLACE_LABELS[scope]
}

// The email signup at the bottom of the home page. It starts on the place
// the hero card picked, says so, and lets the reader switch places here.
function AlertsCard({
  place,
  covered,
  soon,
}: {
  place: JurisdictionSlug | undefined
  // Statewide, then the parishes with receipts.
  covered: Array<JurisdictionSlug>
  // The picked parish has no receipts yet, so this card stands in for them.
  soon: boolean
}) {
  const fromHero: AlertScope = place ?? 'all'
  const [picked, setPicked] = useState<{ from: AlertScope; scope: AlertScope }>(
    { from: fromHero, scope: fromHero },
  )
  // A new place in the hero resets the scope to match it.
  if (picked.from !== fromHero) setPicked({ from: fromHero, scope: fromHero })
  const scope = picked.from === fromHero ? picked.scope : fromHero
  const coveredParishes = covered.filter((slug) => slug !== 'louisiana')
  const useDropdown = coveredParishes.length > 5
  const pillOptions: Array<AlertScope> = useDropdown
    ? [
        'all',
        'louisiana',
        ...(scope !== 'all' && scope !== 'louisiana' ? [scope] : []),
      ]
    : [
        'all',
        ...covered,
        ...(place === undefined || covered.includes(place) ? [] : [place]),
      ]

  return (
    <section
      className={`panel-violet px-5 py-10 sm:px-10 sm:py-14 ${soon ? '' : 'mt-14 sm:mt-20'}`}
    >
      <div className="mx-auto max-w-[520px] text-center">
        <h2 className="title-section">
          {soon && scope === place ? (
            <>
              No records from {PLACE_LABELS[scope]} yet. Get an email when we
              add it.
            </>
          ) : (
            <>
              Get an email when something big drops
              {scope === 'all'
                ? ' in your parish'
                : scope === 'louisiana'
                  ? ' statewide'
                  : ` in ${PLACE_LABELS[scope]}`}
              .
            </>
          )}
        </h2>
        <div className="mt-6">
          {/* All Louisiana uses one first-class 'all' follow so it covers new
              parishes automatically and never hits per-call follow limits. */}
          <AlertSignup
            allowCadenceChoice
            cadence="both"
            key={fromHero}
            scopeLabel={scopeLabel(scope)}
            targets={[
              {
                targetType: 'jurisdiction',
                targetKey: scope === 'all' ? ALL_JURISDICTIONS_KEY : scope,
              },
            ]}
          >
            <div>
              <p className="mb-2 text-[15px] font-[600] text-ink">Where</p>
              <div
                aria-label="Send alerts for"
                className="flex flex-wrap gap-2"
                role="group"
              >
                {pillOptions.map((option) => (
                  <button
                    aria-pressed={option === scope}
                    className="scope-pill"
                    key={option}
                    onClick={() => setPicked({ from: fromHero, scope: option })}
                    type="button"
                  >
                    {scopeLabel(option)}
                  </button>
                ))}
              </div>
              {useDropdown ? (
                <select
                  aria-label="Pick a parish"
                  className="field mt-2"
                  onChange={(event) => {
                    const next = parsePlace(event.target.value)
                    if (next) setPicked({ from: fromHero, scope: next })
                  }}
                  value={
                    scope !== 'all' &&
                    scope !== 'louisiana' &&
                    coveredParishes.includes(scope)
                      ? scope
                      : ''
                  }
                >
                  <option value="">Or pick a parish…</option>
                  {coveredParishes.map((slug) => (
                    <option key={slug} value={slug}>
                      {PLACE_LABELS[slug]}
                    </option>
                  ))}
                </select>
              ) : null}
              <p className="mt-3 text-[14.5px] text-ink-soft">
                Want one story instead?{' '}
                <Link className="font-[550]" to="/following">
                  Pick trackers
                </Link>
              </p>
            </div>
          </AlertSignup>
        </div>
      </div>
    </section>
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
    api.receipts.public.feedCards,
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
