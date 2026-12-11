import { useQuery } from 'convex/react'
import { useId, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { ALL_JURISDICTIONS_KEY } from '../../../convex/validators'
import type {
  FollowCadence,
  JurisdictionSlug,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { PageTitle, Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { trackedParishes } from '../home/parishes'
import { PLACES, PLACE_LABELS, parsePlace } from '../../lib/labels'
import type { FollowTarget } from '../../lib/types'

// The first pick is saved with the code. The rest go in one addFollows
// call, which takes 12.
const MAX_PICKS = 13

function toggle<T extends string>(list: Array<T>, value: T, on: boolean) {
  return on ? [...new Set([...list, value])] : list.filter((v) => v !== value)
}

export function FollowingPage({
  place,
  tracker,
}: {
  place: JurisdictionSlug | undefined
  tracker: string | undefined
}) {
  const trackers = useQuery(api.trackers.featured)
  const overview = useQuery(api.receipts.public.overview)
  const [allLouisiana, setAllLouisiana] = useState(false)
  const [places, setPlaces] = useState<Array<JurisdictionSlug>>(
    place ? [place] : [],
  )
  const addId = useId()
  // Statewide, then the parishes with receipts. A parish with no source
  // yet gets a row once it is picked, here or from the home page.
  const covered: Array<JurisdictionSlug> = [
    'louisiana',
    ...trackedParishes(overview?.places.map((entry) => entry.jurisdictionSlug)),
  ]
  const added = places.filter((slug) => !covered.includes(slug))
  const rest = PLACES.filter(
    (slug) => !covered.includes(slug) && !added.includes(slug),
  )
  const [trackerSlugs, setTrackerSlugs] = useState<Array<string>>(
    tracker ? [tracker] : [],
  )
  const [cadence, setCadence] = useState<FollowCadence>('both')

  // Ignore a ?tracker= that is not a real tracker.
  const knownTrackers = trackerSlugs.filter(
    (slug) => trackers?.some((item) => item.slug === slug) ?? false,
  )
  const targets: Array<FollowTarget> = [
    ...(allLouisiana
      ? [
          {
            targetType: 'jurisdiction' as const,
            targetKey: ALL_JURISDICTIONS_KEY,
          },
        ]
      : places.map((key) => ({
          targetType: 'jurisdiction' as const,
          targetKey: key,
        }))),
    ...knownTrackers.map((key) => ({
      targetType: 'tracker' as const,
      targetKey: key,
    })),
  ]

  return (
    <>
      <PageTitle>Get alerts</PageTitle>
      <p className="lede mt-3">
        No account. Pick what to watch, then confirm your email.
      </p>
      <Section title="Places">
        <fieldset className="grid gap-2">
          <legend className="sr-only">Places</legend>
          <label className="choice">
            <input
              checked={allLouisiana}
              onChange={(event) => setAllLouisiana(event.target.checked)}
              type="checkbox"
            />
            <span className="text-[17px] leading-snug font-[550]">
              All Louisiana (statewide &amp; every parish)
            </span>
          </label>
          {[...covered, ...added].map((slug) => (
            <label className="choice" key={slug}>
              <input
                checked={!allLouisiana && places.includes(slug)}
                disabled={allLouisiana}
                onChange={(event) =>
                  setPlaces(toggle(places, slug, event.target.checked))
                }
                type="checkbox"
              />
              <span className="text-[17px] leading-snug font-[550]">
                {slug === 'louisiana' ? 'Statewide money' : PLACE_LABELS[slug]}
                {/* Wait for the overview, so a covered parish never says
                    this while it loads. A capped overview did not count
                    every receipt, so it cannot say this at all. */}
                {overview !== undefined &&
                !overview.capped &&
                added.includes(slug) ? (
                  <span className="block text-[14.5px] font-[450] text-ink-soft">
                    No records yet. Your alerts start when we add this parish.
                  </span>
                ) : null}
              </span>
            </label>
          ))}
        </fieldset>
        <label
          className="mt-5 mb-2 block text-[15px] font-[600] text-ink"
          htmlFor={addId}
        >
          Don&rsquo;t see your parish?
        </label>
        <select
          className="field"
          id={addId}
          onChange={(event) => {
            const slug = parsePlace(event.target.value)
            if (slug) setPlaces(toggle(places, slug, true))
          }}
          value=""
        >
          <option value="">Add another parish</option>
          {rest.map((slug) => (
            <option key={slug} value={slug}>
              {PLACE_LABELS[slug]}
            </option>
          ))}
        </select>
        {/* A capped overview did not count every receipt, so a parish in
            this list may have records. */}
        {overview?.capped ? null : (
          <p className="mt-2 text-[14.5px] text-ink-soft">
            We don&rsquo;t have records from these parishes yet. Follow one and
            your alerts start when we add it.
          </p>
        )}
      </Section>
      <Section title="Trackers">
        <fieldset className="grid gap-2">
          <legend className="sr-only">Trackers</legend>
          {trackers === undefined ? (
            <div aria-busy="true" className="skeleton h-[72px]" />
          ) : (
            trackers.map((item) => (
              <label className="choice" key={item._id}>
                <input
                  checked={trackerSlugs.includes(item.slug)}
                  onChange={(event) =>
                    setTrackerSlugs(
                      toggle(trackerSlugs, item.slug, event.target.checked),
                    )
                  }
                  type="checkbox"
                />
                <TrackerArt
                  category={item.category}
                  className="w-16 flex-none rounded-[8px]"
                  slug={item.slug}
                />
                <span className="text-[17px] leading-snug font-[550]">
                  {item.title}
                </span>
              </label>
            ))
          )}
        </fieldset>
      </Section>
      <Section title="How often">
        <fieldset className="grid gap-2">
          <legend className="sr-only">How often</legend>
          {(
            [
              ['instant', 'Instant (major items only)'],
              ['weekly', 'Weekly roundup'],
              ['both', 'Both (instant + weekly roundup)'],
            ] as const
          ).map(([value, label]) => (
            <label className="choice" key={value}>
              <input
                checked={cadence === value}
                name="cadence"
                onChange={() => setCadence(value)}
                type="radio"
              />
              <span className="text-[17px] font-[550]">{label}</span>
            </label>
          ))}
        </fieldset>
      </Section>
      <Section title="Your email">
        <AlertSignup
          cadence={cadence}
          disabled={targets.length === 0 || targets.length > MAX_PICKS}
          targets={targets}
        />
        {targets.length === 0 ? (
          <p className="mt-2 text-[15px] text-ink-soft">
            Pick at least one place or tracker.
          </p>
        ) : targets.length > MAX_PICKS ? (
          <p className="mt-2 text-[15px] text-ink-soft">
            Pick up to {MAX_PICKS} places and trackers at a time.
          </p>
        ) : null}
      </Section>
    </>
  )
}
