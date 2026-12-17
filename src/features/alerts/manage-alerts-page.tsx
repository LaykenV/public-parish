import { Link } from '@tanstack/react-router'
import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { CadencePicker } from '../../components/cadence-picker'
import { PageTitle } from '../../components/section'
import { followPlaceLabel } from '../../lib/labels'
import { trackerName } from '../tracker/tracker-name'

type AlertsView = FunctionReturnType<typeof api.email.management.view>
type Follow = NonNullable<AlertsView>['follows'][number]

export function ManageAlertsPage({ token }: { token: string }) {
  // The server checks expiry on its own clock on load and after each change.
  const openView = useMutation(api.email.management.view)
  const setCadence = useMutation(api.email.management.setCadence)
  const removeFollow = useMutation(api.email.management.removeFollow)
  const trackers = useQuery(api.trackers.featured)
  const [view, setView] = useState<AlertsView | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState<Follow['followId'] | null>(null)

  const reload = useCallback(async () => {
    try {
      setView(await openView({ token }))
    } catch {
      setError('Could not load your alerts. Reload this page to try again.')
    }
  }, [openView, token])

  useEffect(() => {
    void reload()
  }, [reload])

  async function save(
    followId: Follow['followId'],
    cadence?: Follow['cadence'],
  ) {
    setError(null)
    setSaving(followId)
    try {
      if (cadence) await setCadence({ token, followId, cadence })
      else await removeFollow({ token, followId })
    } catch {
      setError(
        'That did not save. Try again or use the link in your newest email.',
      )
    }
    await reload()
    setSaving(null)
  }

  const nameOf = (follow: Follow) => {
    if (follow.targetType === 'jurisdiction') {
      return followPlaceLabel(follow.targetKey)
    }
    const tracker = trackers?.find((item) => item.slug === follow.targetKey)
    return tracker ? trackerName(tracker) : follow.targetKey
  }

  if (view === null) {
    return (
      <>
        <PageTitle>This link has expired</PageTitle>
        <p className="lede mt-4">
          Use the link in your newest Public Parish email.
        </p>
      </>
    )
  }

  return (
    <div className="mx-auto max-w-[580px]">
      <PageTitle>Your email alerts</PageTitle>
      {error ? (
        <p className="mt-4 font-medium text-alert" role="alert">
          {error}
        </p>
      ) : null}
      {view === undefined ? (
        !error && (
          <div
            aria-busy="true"
            aria-label="Loading alerts"
            className="skeleton mt-8 h-28 w-full"
          />
        )
      ) : view.state === 'unsubscribed' ? (
        <p className="reading mt-4">
          You’ve unsubscribed from all Public Parish email.
        </p>
      ) : (
        <>
          <p className="lede mt-3">
            {view.follows.length
              ? 'Choose how often to get each alert. Changes save automatically.'
              : 'You aren’t following any places or trackers.'}
          </p>
          <ul className="mt-6 divide-y divide-line border-y border-line">
            {view.follows.map((follow) => {
              const name = nameOf(follow)
              return (
                <li
                  className="pt-2 pb-5"
                  key={follow.followId}
                  aria-busy={saving === follow.followId}
                >
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <h2 className="text-lg leading-snug font-bold tracking-tight">
                      {name}
                    </h2>
                    <button
                      aria-label={`Remove ${name}`}
                      className="min-h-11 text-[15px] font-semibold text-ink-soft hover:text-alert"
                      disabled={saving !== null}
                      onClick={() => void save(follow.followId)}
                      type="button"
                    >
                      Remove
                    </button>
                  </div>
                  <CadencePicker
                    disabled={saving !== null}
                    legend={`How often for ${name}`}
                    onChange={(cadence) => {
                      if (cadence !== follow.cadence)
                        void save(follow.followId, cadence)
                    }}
                    value={follow.cadence}
                  />
                </li>
              )
            })}
          </ul>
          <div className="mt-4 flex flex-wrap justify-between gap-x-5">
            <Link
              className="inline-flex min-h-11 items-center font-semibold no-underline hover:underline"
              to="/following"
            >
              Add alerts
            </Link>
            <Link
              className="link-quiet text-alert"
              params={{ token }}
              to="/email/unsubscribe/$token"
            >
              Unsubscribe from all email
            </Link>
          </div>
        </>
      )}
    </div>
  )
}
