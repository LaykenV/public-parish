import { Link } from '@tanstack/react-router'
import { useAction, useMutation } from 'convex/react'
import { useEffect, useId, useRef, useState } from 'react'

import { api } from '../../convex/_generated/api'
import type { FollowCadence } from '../../convex/validators'
import { errorMessage } from '../lib/browser'
import type { FollowTarget } from '../lib/types'
import { CADENCE_OPTIONS, CadencePicker } from './cadence-picker'
import { Spinner } from './spinner'

type Cadence = FollowCadence
type Step =
  | { name: 'email' }
  | {
      name: 'code'
      challengeId: string
      targets: Array<FollowTarget>
      cadence: Cadence
    }
  | { name: 'done'; token: string; cadence: Cadence }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SEND_FAILED = 'That did not go through. Try again in a minute.'

function cadenceSummary(value: Cadence): string {
  const option = CADENCE_OPTIONS.find((item) => item.value === value)
  return option ? `${option.label} · ${option.note}` : value
}

function SubmitButton({
  busy,
  busyLabel,
  disabled,
  label,
}: {
  busy: boolean
  busyLabel: string
  disabled: boolean
  label: string
}) {
  return (
    <button
      aria-busy={busy || undefined}
      className="btn btn-primary flex-none sm:min-w-[8.25rem]"
      disabled={busy || disabled}
      type="submit"
    >
      <span className="btn-busy-label">
        <span className={busy ? 'invisible' : undefined}>{label}</span>
        {busy ? (
          <>
            <Spinner />
            <span className="sr-only">{busyLabel}</span>
          </>
        ) : null}
      </span>
    </button>
  )
}

// Email, then a 6-digit code, then done. One code check covers every pick:
// the first target is confirmed with the code and the rest are added with
// the token that comes back. Every step sits inside a fixed minimum-height
// frame with the same input-and-button geometry so advancing never shifts
// the page.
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
  const codeInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (step.name === 'code') {
      codeInputRef.current?.focus()
    }
  }, [step.name])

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
        setStep({
          name: 'done',
          token: result.managementToken,
          cadence: step.cadence,
        })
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

  const frameClass = allowCadenceChoice
    ? 'min-h-[14.5rem] sm:min-h-[12.25rem]'
    : 'min-h-[7rem] sm:min-h-[5.5rem]'

  if (step.name === 'done') {
    return (
      <div
        className={`${frameClass} flex flex-col justify-center rounded-[12px] border border-line bg-white p-5 text-left`}
        role="status"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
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
          <span className="text-[13px] font-[550] text-ink-soft">
            {cadenceSummary(step.cadence)}
          </span>
        </div>
        <p className="mt-3 text-[17px] font-[650] text-ink">
          You are set. Watch your inbox for alerts.
        </p>
        <p className="mt-1 text-[14.5px] text-ink-soft">
          Reply to any alert email anytime to ask a question.
        </p>
        <p className="mt-2 text-[15px]">
          <Link
            className="inline-flex min-h-10 items-center font-[550]"
            params={{ token: step.token }}
            to="/email/manage/$token"
          >
            Change or stop alerts
          </Link>
        </p>
        {error ? (
          <p className="mt-2 text-[14.5px] text-alert" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    )
  }

  if (step.name === 'code') {
    return (
      <form
        className={`${frameClass} flex flex-col justify-between text-left`}
        onSubmit={submitCode}
      >
        <div className="mb-3 rounded-[12px] border border-line bg-white px-4 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <label
              className="text-[15px] font-[600] text-ink"
              htmlFor={`${id}-code`}
            >
              Enter the 6-digit code sent to{' '}
              <span className="break-all font-[650] text-violet-deep">
                {email.trim()}
              </span>
            </label>
            <button
              className="text-[14px] font-[550] text-ink-soft underline decoration-line-strong underline-offset-4 hover:text-violet"
              disabled={busy}
              onClick={() => {
                setError(null)
                setStep({ name: 'email' })
              }}
              type="button"
            >
              Use a different email
            </button>
          </div>
          {allowCadenceChoice ? (
            <p className="mt-1 text-[13px] text-ink-soft">
              {cadenceSummary(step.cadence)}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            autoComplete="one-time-code"
            className="field font-[600] tracking-[0.28em] tabular-nums"
            id={`${id}-code`}
            inputMode="numeric"
            maxLength={6}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
            pattern="[0-9]{6}"
            placeholder="000000"
            ref={codeInputRef}
            required
            value={code}
          />
          <SubmitButton
            busy={busy}
            busyLabel="Checking"
            disabled={code.length !== 6}
            label="Confirm"
          />
        </div>
        <div className="mt-2 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[14.5px]">
          {error ? (
            <p className="font-[550] text-alert" role="alert">
              {error}
            </p>
          ) : (
            <span className="text-ink-soft">Code expires in 10 minutes.</span>
          )}
          <button
            className={`font-[550] underline decoration-line-strong underline-offset-4 hover:text-violet ${needsNewCode ? 'text-violet' : 'text-ink-soft'}`}
            disabled={busy}
            onClick={() => void sendCode(step.targets, step.cadence)}
            type="button"
          >
            Send a new code
          </button>
        </div>
      </form>
    )
  }

  return (
    <form
      className={`${frameClass} flex flex-col justify-between text-left`}
      noValidate
      onSubmit={submitEmail}
    >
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
      <div>
        <label className="sr-only" htmlFor={`${id}-email`}>
          Email address
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            autoComplete="email"
            className="field"
            id={`${id}-email`}
            inputMode="email"
            onChange={(event) => {
              setEmail(event.target.value)
              if (error) setError(null)
            }}
            placeholder="you@example.com"
            type="email"
            value={email}
          />
          <SubmitButton
            busy={busy}
            busyLabel="Sending"
            disabled={disabled}
            label={buttonLabel}
          />
        </div>
        <div className="mt-2 min-h-7">
          {error ? (
            <p className="text-[14.5px] font-[550] text-alert" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      </div>
    </form>
  )
}
