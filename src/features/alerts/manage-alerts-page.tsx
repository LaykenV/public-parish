import { useMutation, useQuery } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { PageTitle } from '../../components/section'
import { PLACE_LABELS, PLACES } from '../../lib/labels'

type AlertsView = FunctionReturnType<typeof api.email.management.view>
type Follow = NonNullable<AlertsView>['follows'][number]

export function ManageAlertsPage({ token }: { token: string }) {
  // The server checks the link's expiry on its own clock each time this
  // runs, so it is a mutation called on load and after each change.
  const openView = useMutation(api.email.management.view)
  const setCadence = useMutation(api.email.management.setCadence)
  const removeFollow = useMutation(api.email.management.removeFollow)
  const unsubscribe = useMutation(api.email.management.unsubscribe)
  const trackers = useQuery(api.trackers.featured)
  const [view, setView] = useState<AlertsView | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    try {
      setView(await openView({ token }))
    } catch {
      setView(null)
    }
  }, [openView, token])

  useEffect(() => {
    void reload()
  }, [reload])

  const run = async (work: () => Promise<unknown>) => {
    setError(null)
    try {
      await work()
    } catch {
      setError('That did not save. This link may have expired.')
    }
    await reload()
  }

  const nameOf = (follow: Follow) => {
    if (follow.targetType === 'jurisdiction') {
      const place = PLACES.find((slug) => slug === follow.targetKey)
      return place ? PLACE_LABELS[place] : follow.targetKey
    }
    return (
      trackers?.find((tracker) => tracker.slug === follow.targetKey)?.title ??
      follow.targetKey
    )
  }

  if (view === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading alerts">
        <div className="skeleton h-10 w-2/3" />
        <div className="skeleton mt-8 h-28 w-full rounded-(--radius-card)" />
      </div>
    )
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
    <>
      <PageTitle>Your email alerts</PageTitle>
      {view.state === 'unsubscribed' ? (
        <p className="reading mt-4">
          You are unsubscribed. Public Parish will not email you.
        </p>
      ) : view.follows.length === 0 ? (
        <p className="reading mt-4">
          You are not following anything right now.
        </p>
      ) : null}
      <ul className="mt-8 grid gap-3">
        {view.follows.map((follow) => (
          <li className="card p-5" key={follow.followId}>
            <p className="text-[18px] leading-snug font-[650] tracking-[-0.015em]">
              {nameOf(follow)}
            </p>
            <p className="mt-1 text-[15px] text-ink-soft">
              {follow.cadence === 'instant'
                ? 'Instant email for major items'
                : 'Weekly roundup'}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                className="btn btn-secondary"
                onClick={() =>
                  run(() =>
                    setCadence({
                      token,
                      followId: follow.followId,
                      cadence:
                        follow.cadence === 'instant' ? 'weekly' : 'instant',
                    }),
                  )
                }
                type="button"
              >
                {follow.cadence === 'instant'
                  ? 'Switch to weekly'
                  : 'Switch to instant'}
              </button>
              <button
                className="btn btn-secondary"
                onClick={() =>
                  run(() => removeFollow({ token, followId: follow.followId }))
                }
                type="button"
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
      {view.state !== 'unsubscribed' ? (
        <button
          className="btn btn-secondary mt-10 text-alert"
          onClick={() => run(() => unsubscribe({ token }))}
          type="button"
        >
          Unsubscribe from all email
        </button>
      ) : null}
      {error ? (
        <p className="mt-4 text-[15px] font-[550] text-alert" role="alert">
          {error}
        </p>
      ) : null}
    </>
  )
}
