import { Link } from '@tanstack/react-router'
import { useAction, useMutation } from 'convex/react'
import { useId, useState } from 'react'

import { api } from '../../convex/_generated/api'
import type { FollowCadence } from '../../convex/validators'
import { errorMessage } from '../lib/browser'
import type { FollowTarget } from '../lib/types'
import { CadencePicker } from './cadence-picker'

type Cadence = FollowCadence
type Step =
  | { name: 'email' }
  | {
      name: 'code'
      challengeId: string
      targets: Array<FollowTarget>
      cadence: Cadence
    }
  | { name: 'done'; token: string }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SEND_FAILED = 'That did not go through. Try again in a minute.'

// Email, then a 6-digit code, then done. One code check covers every pick:
// the first target is confirmed with the code and the rest are added with
// the token that comes back. With allowCadenceChoice, the form shows the
// Instant, Weekly, Both picker and starts on `cadence`; without it, the
// caller decides how often.
export function AlertSignup({
  targets,
  cadence = 'both',
  allowCadenceChoice = false,
  disabled = false,
  buttonLabel = 'Get alerts',
}: {
  targets: Array<FollowTarget>
  cadence?: Cadence
  allowCadenceChoice?: boolean
  disabled?: boolean
  buttonLabel?: string
}) {
  const requestFollow = useAction(api.email.subscriptions.requestEmailFollow)
  const verifyFollow = useAction(api.email.subscriptions.verifyEmailFollow)
  const addFollows = useMutation(api.email.management.addFollows)
  const [step, setStep] = useState<Step>({ name: 'email' })
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [needsNewCode, setNeedsNewCode] = useState(false)
  const [chosen, setChosen] = useState<Cadence>(cadence)
  const active = allowCadenceChoice ? chosen : cadence
  const id = useId()

  const sendCode = async (picks: Array<FollowTarget>, how: Cadence) => {
    const first = picks.at(0)
    if (!first) return
    setBusy(true)
    setError(null)
    setNeedsNewCode(false)
    try {
      const { challengeId } = await requestFollow({
        email: email.trim(),
        ...first,
        cadence: how,
      })
      setCode('')
      setStep({ name: 'code', challengeId, targets: picks, cadence: how })
    } catch (caught) {
      setError(errorMessage(caught, SEND_FAILED))
    } finally {
      setBusy(false)
    }
  }

  const submitEmail = (event: React.FormEvent) => {
    event.preventDefault()
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError('Enter a valid email address.')
      return
    }
    void sendCode(targets, active)
  }

  const submitCode = async (event: React.FormEvent) => {
    event.preventDefault()
    if (step.name !== 'code') return
    setBusy(true)
    setError(null)
    try {
      const result = await verifyFollow({
        challengeId: step.challengeId,
        code: code.trim(),
      })
      if (result.status === 'verified') {
        const rest = step.targets.slice(1)
        if (rest.length > 0) {
          try {
            await addFollows({
              token: result.managementToken,
              targets: rest,
              cadence: step.cadence,
            })
          } catch (caught) {
            setError(
              errorMessage(
                caught,
                'Some picks did not save. Open your alert settings to check.',
              ),
            )
          }
        }
        setStep({ name: 'done', token: result.managementToken })
        return
      }
      if (result.status === 'wrong') {
        setError(
          `That code is not right. ${result.attemptsRemaining} ${result.attemptsRemaining === 1 ? 'try' : 'tries'} left.`,
        )
        return
      }
      setNeedsNewCode(true)
      setError(
        result.status === 'expired'
          ? 'That code expired.'
          : result.status === 'exhausted'
            ? 'Too many wrong tries for that code.'
            : 'That code no longer works.',
      )
    } catch (caught) {
      setError(errorMessage(caught, SEND_FAILED))
    } finally {
      setBusy(false)
    }
  }

  if (step.name === 'done') {
    return (
      <div className="panel p-5" role="status">
        <span className="chip chip-verified">
          <svg
            aria-hidden="true"
            className="size-3.5"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2.5"
            viewBox="0 0 16 16"
          >
            <path d="M3 8.5l3.2 3L13 4.5" />
          </svg>
          Confirmed
        </span>
        <p className="mt-3 text-[17px] font-[600]">
          You are set. Watch your inbox for alerts.
        </p>
        <p className="text-[15px]">
          <Link
            className="inline-flex min-h-11 items-center"
            params={{ token: step.token }}
            to="/email/manage/$token"
          >
            Change or stop alerts
          </Link>
        </p>
        {error ? (
          <p className="mt-2 text-[15px] text-alert" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  const errorLine = error ? (
    <p className="mt-2 text-[15px] font-[550] text-alert" role="alert">
      {error}
    </p>
  ) : null

  if (step.name === 'code') {
    return (
      <form onSubmit={submitCode}>
        <label className="block text-[15px] font-[600]" htmlFor={`${id}-code`}>
          Enter the 6-digit code we sent to {email.trim()}
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            autoComplete="one-time-code"
            className="field tracking-[0.3em] tabular-nums sm:max-w-[14rem]"
            id={`${id}-code`}
            inputMode="numeric"
            maxLength={6}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
            pattern="[0-9]{6}"
            required
            value={code}
          />
          <button
            className="btn btn-primary"
            disabled={busy || code.length !== 6}
            type="submit"
          >
            {busy ? 'Checking' : 'Confirm'}
          </button>
        </div>
        {errorLine}
        <div className="mt-2 flex flex-wrap gap-x-4 text-[15px]">
          <button
            className={`link-quiet ${needsNewCode ? 'font-[600] text-violet' : ''}`}
            disabled={busy}
            onClick={() => void sendCode(step.targets, step.cadence)}
            type="button"
          >
            Send a new code
          </button>
          <button
            className="link-quiet"
            onClick={() => {
              setError(null)
              setStep({ name: 'email' })
            }}
            type="button"
          >
            Use a different email
          </button>
        </div>
      </form>
    )
  }

  return (
    <form noValidate onSubmit={submitEmail}>
      {allowCadenceChoice ? (
        <div className="mb-3">
          <CadencePicker
            legend="How often"
            onChange={setChosen}
            showLegend
            value={chosen}
          />
        </div>
      ) : null}
      <label className="sr-only" htmlFor={`${id}-email`}>
        Email address
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          autoComplete="email"
          className="field"
          id={`${id}-email`}
          inputMode="email"
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
          type="email"
          value={email}
        />
        <button
          className="btn btn-primary flex-none"
          disabled={busy || disabled}
          type="submit"
        >
          {busy ? 'Sending' : buttonLabel}
        </button>
      </div>
      {errorLine}
    </form>
  )
}
