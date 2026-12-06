import { useAuthActions } from '@convex-dev/auth/react'
import {
  useOauth,
  useSignInWithGoogle,
} from '@convex-dev/auth/providers/oauth/react'
import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { CardsTab } from './cards-tab'
import { HealthTab } from './health-tab'
import { RadarTab } from './radar-tab'

export type StudioTab = 'radar' | 'cards' | 'health'

const TABS: Array<[StudioTab, string]> = [
  ['radar', 'Video radar'],
  ['cards', 'Card generator'],
  ['health', 'Sources and AI budget'],
]

const SIGN_IN_ERRORS = {
  access_denied: 'Google sign-in was canceled.',
  expired: 'The Google sign-in request expired. Try again.',
  invalid_flow: 'Public Parish could not restore that sign-in request.',
  oauth_error: 'Google sign-in did not finish. Try again.',
  rejected: 'Public Parish could not use that Google account.',
} as const

const title = (
  <h1 className="text-[30px] leading-[1.1] font-black tracking-[-0.02em]">
    Studio
  </h1>
)

// The owner tabs mount only after currentUser says isOwner, so a visitor
// never runs an owner query.
export function StudioPage({ tab, slug }: { tab: StudioTab; slug?: string }) {
  const user = useQuery(api.auth.currentUser)
  const { signOut } = useAuthActions()
  if (user === undefined) {
    return <div className="placeholder-bar h-6 w-48" aria-busy="true" />
  }
  if (user === null) return <SignIn />
  if (!user.isOwner) {
    return (
      <>
        {title}
        <p className="reading mt-4">
          This account does not have studio access.
        </p>
        <button
          className="btn btn-secondary mt-6"
          onClick={() => void signOut()}
          type="button"
        >
          Sign out
        </button>
      </>
    )
  }
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        {title}
        <button
          className="min-h-11 text-[15px] text-ink-soft underline"
          onClick={() => void signOut()}
          type="button"
        >
          Sign out
        </button>
      </div>
      <nav
        aria-label="Studio"
        className="scroll-row mt-4 flex gap-5 overflow-x-auto border-b border-rule"
      >
        {TABS.map(([key, label]) => (
          <Link
            aria-current={tab === key ? 'page' : undefined}
            className="inline-flex min-h-11 flex-none items-center border-b-[3px] border-transparent font-bold text-ink-soft no-underline aria-[current=page]:border-ink aria-[current=page]:text-ink"
            key={key}
            search={{ tab: key }}
            to="/studio"
          >
            {label}
          </Link>
        ))}
      </nav>
      <div className="mt-6">
        {tab === 'radar' ? <RadarTab /> : null}
        {tab === 'cards' ? <CardsTab slug={slug} /> : null}
        {tab === 'health' ? <HealthTab /> : null}
      </div>
    </>
  )
}

function SignIn() {
  const { signInGoogle } = useSignInWithGoogle(api.auth)
  const { flowError } = useOauth()
  const [busy, setBusy] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const start = async () => {
    setBusy(true)
    setStartError(null)
    try {
      await signInGoogle({ redirectTo: window.location.href })
    } catch {
      setStartError('Google sign-in could not start. Try again.')
      setBusy(false)
    }
  }
  const error =
    startError ??
    (flowError
      ? flowError.code === 'rejected' && flowError.message
        ? flowError.message
        : SIGN_IN_ERRORS[flowError.code]
      : null)
  return (
    <>
      {title}
      <p className="reading mt-4">Owner sign-in only.</p>
      <button
        className="btn btn-primary mt-6"
        disabled={busy}
        onClick={() => void start()}
        type="button"
      >
        Sign in with Google
      </button>
      {error ? (
        <p className="mt-3 font-semibold text-alert" role="alert">
          {error}
        </p>
      ) : null}
    </>
  )
}
