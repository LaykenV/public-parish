import { useMutation } from 'convex/react'
import type { FunctionReturnType } from 'convex/server'
import { useCallback, useEffect, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { Button } from '../../components/ui/button'

const PLACE_NAMES: Record<string, string> = {
  louisiana: 'Statewide',
  'lafayette-parish': 'Lafayette Parish',
  'rapides-parish': 'Rapides Parish',
  'east-baton-rouge-parish': 'East Baton Rouge Parish',
}

type AlertsView = FunctionReturnType<typeof api.email.management.view>

export function ManageAlertsPage({ token }: { token: string }) {
  // The server checks the link's expiry on its own clock each time this
  // runs, so it is a mutation called on load and after each change.
  const openView = useMutation(api.email.management.view)
  const setCadence = useMutation(api.email.management.setCadence)
  const removeFollow = useMutation(api.email.management.removeFollow)
  const unsubscribe = useMutation(api.email.management.unsubscribe)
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

  if (view === undefined) return <p>Loading your alerts.</p>
  if (view === null) {
    return (
      <>
        <h1 className="text-2xl font-semibold">This link has expired</h1>
        <p className="mt-3">Use the link in your newest Public Parish email.</p>
      </>
    )
  }

  return (
    <>
      <h1 className="text-2xl font-semibold">Your email alerts</h1>
      {view.state === 'unsubscribed' ? (
        <p className="mt-3">
          You are unsubscribed. Public Parish will not email you.
        </p>
      ) : null}
      {view.follows.length === 0 && view.state !== 'unsubscribed' ? (
        <p className="mt-3">You are not following anything right now.</p>
      ) : null}
      <ul className="mt-6 space-y-3">
        {view.follows.map((follow) => (
          <li
            className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-4"
            key={follow.followId}
          >
            <span className="flex-1 font-medium">
              {follow.targetType === 'jurisdiction'
                ? (PLACE_NAMES[follow.targetKey] ?? follow.targetKey)
                : `Tracker: ${follow.targetKey}`}
            </span>
            <Button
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
              size="sm"
              variant="outline"
            >
              {follow.cadence === 'instant'
                ? 'Instant. Switch to weekly'
                : 'Weekly. Switch to instant'}
            </Button>
            <Button
              onClick={() =>
                run(() => removeFollow({ token, followId: follow.followId }))
              }
              size="sm"
              variant="ghost"
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {view.state !== 'unsubscribed' ? (
        <Button
          className="mt-8"
          onClick={() => run(() => unsubscribe({ token }))}
          variant="destructive-outline"
        >
          Unsubscribe from all email
        </Button>
      ) : null}
      {error ? (
        <p className="mt-4 text-destructive-foreground" role="alert">
          {error}
        </p>
      ) : null}
    </>
  )
}
