import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type {
  FollowCadence,
  JurisdictionSlug,
} from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { PageTitle, Section } from '../../components/section'
import { TrackerArt } from '../../components/tracker-art'
import { PLACES, PLACE_LABELS } from '../../lib/labels'
import type { FollowTarget } from '../../lib/types'

function toggle(list: Array<string>, value: string, on: boolean) {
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
  const [places, setPlaces] = useState<Array<string>>(place ? [place] : [])
  const [trackerSlugs, setTrackerSlugs] = useState<Array<string>>(
    tracker ? [tracker] : [],
  )
  const [cadence, setCadence] = useState<FollowCadence>('both')

  // Ignore a ?tracker= that is not a real tracker.
  const knownTrackers = trackerSlugs.filter(
    (slug) => trackers?.some((item) => item.slug === slug) ?? false,
  )
  const targets: Array<FollowTarget> = [
    ...places.map((key) => ({
      targetType: 'jurisdiction' as const,
      targetKey: key,
    })),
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
          {PLACES.map((slug) => (
            <label className="choice" key={slug}>
              <input
                checked={places.includes(slug)}
                onChange={(event) =>
                  setPlaces(toggle(places, slug, event.target.checked))
                }
                type="checkbox"
              />
              <span className="text-[17px] font-[550]">
                {slug === 'louisiana' ? 'Statewide money' : PLACE_LABELS[slug]}
              </span>
            </label>
          ))}
        </fieldset>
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
          disabled={targets.length === 0}
          targets={targets}
        />
        {targets.length === 0 ? (
          <p className="mt-2 text-[15px] text-ink-soft">
            Pick at least one place or tracker.
          </p>
        ) : null}
      </Section>
    </>
  )
}
