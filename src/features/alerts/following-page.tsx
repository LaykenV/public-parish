import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type { JurisdictionSlug } from '../../../convex/validators'
import { AlertSignup } from '../../components/alert-signup'
import { PageTitle, Section } from '../../components/section'
import { PLACES } from '../../lib/labels'
import type { FollowTarget } from '../../lib/types'

const PLACE_CHOICES: Record<JurisdictionSlug, string> = {
  louisiana: 'Statewide money',
  'lafayette-parish': 'Lafayette Parish',
  'rapides-parish': 'Rapides Parish',
  'east-baton-rouge-parish': 'East Baton Rouge Parish',
}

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
  const [cadence, setCadence] = useState<'instant' | 'weekly'>('instant')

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
      <p className="mt-3 font-serif text-[18px] leading-[1.55] text-ink-soft">
        No account. Pick what to watch, enter your email, and confirm a code.
      </p>
      <Section title="Places">
        <fieldset className="space-y-2">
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
              <span className="text-[17px] font-bold">
                {PLACE_CHOICES[slug]}
              </span>
            </label>
          ))}
        </fieldset>
      </Section>
      <Section title="Trackers">
        <fieldset className="space-y-2">
          <legend className="sr-only">Trackers</legend>
          {trackers === undefined ? (
            <div className="placeholder-bar h-[52px]" />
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
                <span>
                  <span className="block text-[17px] leading-snug font-bold">
                    {item.title}
                  </span>
                  <span className="block text-[15px] text-ink-soft">
                    {item.statusLabel}
                  </span>
                </span>
              </label>
            ))
          )}
        </fieldset>
      </Section>
      <Section title="How often">
        <fieldset className="space-y-2">
          <legend className="sr-only">How often</legend>
          {(
            [
              ['instant', 'Instant (high-heat only)'],
              ['weekly', 'Weekly roundup'],
            ] as const
          ).map(([value, label]) => (
            <label className="choice" key={value}>
              <input
                checked={cadence === value}
                name="cadence"
                onChange={() => setCadence(value)}
                type="radio"
              />
              <span className="text-[17px] font-bold">{label}</span>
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
