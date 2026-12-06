import { useMutation } from 'convex/react'
import { ConvexError } from 'convex/values'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { PageTitle } from '../../components/section'

// Never unsubscribes on load. Mail scanners open links, so a person has to
// press the button.
export function UnsubscribePage({ token }: { token: string }) {
  const stopByDelivery = useMutation(
    api.email.management.unsubscribeFromDelivery,
  )
  const stopByManageLink = useMutation(api.email.management.unsubscribe)
  const [result, setResult] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const press = async () => {
    setBusy(true)
    setError(null)
    try {
      // The token is either a one-email token or the manage-link token that
      // alert emails carry today. Try both.
      if (await stopByDelivery({ token })) {
        setResult(true)
        return
      }
      await stopByManageLink({ token })
      setResult(true)
    } catch (caught) {
      if (caught instanceof ConvexError) setResult(false)
      else setError('That did not go through. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageTitle>Stop Public Parish email</PageTitle>
      {result === true ? (
        <p className="reading mt-4" role="status">
          You are unsubscribed. Public Parish will not email you.
        </p>
      ) : result === false ? (
        <p className="reading mt-4" role="status">
          This link has expired. Use the link in your newest email.
        </p>
      ) : (
        <>
          <p className="lede mt-4">
            Press the button to stop every alert and roundup.
          </p>
          <button
            className="btn btn-primary mt-8 w-full sm:w-auto"
            disabled={busy}
            onClick={() => void press()}
            type="button"
          >
            Unsubscribe from all email
          </button>
          {error ? (
            <p className="mt-3 text-[15px] font-[550] text-alert" role="alert">
              {error}
            </p>
          ) : null}
        </>
      )}
    </>
  )
}
