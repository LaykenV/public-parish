import { useAuthActions } from '@convex-dev/auth/react'
import {
  useOauth,
  useSignInWithGoogle,
} from '@convex-dev/auth/providers/oauth/react'
import { Link } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { PageTitle } from '../../components/section'
import { CardsTab } from './cards-tab'
import { HealthTab } from './health-tab'
import { RadarTab } from './radar-tab'
import { NewsroomConsole } from '../v3/newsroom-console'

export type StudioTab = 'radar' | 'cards' | 'health'

const TABS: Array<[StudioTab, string]> = [
  ['radar', 'Video radar'],
  ['cards', 'Cards'],
  ['health', 'Sources and budget'],
]

const SIGN_IN_ERRORS = {
  access_denied: 'Google sign-in was canceled.',
  expired: 'The Google sign-in request expired. Try again.',
  invalid_flow: 'Public Parish could not restore that sign-in request.',
  oauth_error: 'Google sign-in did not finish. Try again.',
  rejected: 'Public Parish could not use that Google account.',
} as const

const title = <PageTitle>Studio</PageTitle>

// The owner tabs mount only after currentUser says isOwner, so a visitor
// never runs an owner query.
export function StudioPage({ tab, slug }: { tab: StudioTab; slug?: string }) {
  const user = useQuery(api.auth.currentUser)
  const { signOut } = useAuthActions()
  const [newsroomOpen, setNewsroomOpen] = useState(false)
  if (user === undefined) {
    return (
      <div aria-busy="true" aria-label="Loading studio">
        <div className="skeleton h-10 w-48" />
      </div>
    )
  }
  if (user === null) return <SignIn />
  if (!user.isOwner) {
    return (
      <>
        {title}
        <p className="lede mt-4">This account does not have studio access.</p>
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
          className="link-quiet"
          onClick={() => void signOut()}
          type="button"
        >
          Sign out
        </button>
      </div>
      <nav
        aria-label="Studio"
        className="scroll-row mt-6 flex gap-2 overflow-x-auto"
      >
        {TABS.map(([key, label]) => (
          <Link
            aria-current={!newsroomOpen && tab === key ? 'page' : undefined}
            className="pill text-ink no-underline aria-[current=page]:border-violet aria-[current=page]:bg-violet aria-[current=page]:text-on-violet"
            key={key}
            onClick={() => setNewsroomOpen(false)}
            search={{ tab: key }}
            to="/studio"
          >
            {label}
          </Link>
        ))}
        <button
          aria-current={newsroomOpen ? 'page' : undefined}
          className="pill text-ink no-underline aria-[current=page]:border-violet aria-[current=page]:bg-violet aria-[current=page]:text-on-violet"
          onClick={() => setNewsroomOpen(true)}
          type="button"
        >
          Newsroom (V3)
        </button>
      </nav>
      <div className="mt-8">
        {newsroomOpen ? (
          <NewsroomConsole />
        ) : (
          <>
            {tab === 'radar' ? <RadarTab /> : null}
            {tab === 'cards' ? <CardsTab slug={slug} /> : null}
            {tab === 'health' ? <HealthTab /> : null}
          </>
        )}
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
      <p className="lede mt-4">Owner sign-in only.</p>
      <button
        className="btn btn-primary mt-6"
        disabled={busy}
        onClick={() => void start()}
        type="button"
      >
        Sign in with Google
      </button>
      {error ? (
        <p className="mt-3 text-[15px] font-[550] text-alert" role="alert">
          {error}
        </p>
      ) : null}
    </>
  )
}
