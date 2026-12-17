import { Link } from '@tanstack/react-router'
import { useAction, useMutation } from 'convex/react'
import { useEffect, useId, useRef, useState } from 'react'

import { api } from '../../convex/_generated/api'
import type { FollowTarget } from '../../convex/email/subscriptions'
import type { FollowCadence } from '../../convex/validators'
import { errorMessage } from '../lib/browser'
import { CadencePicker, questionUpdateNames } from './cadence-picker'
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
  | { name: 'done'; token: string }

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const SEND_FAILED = 'That did not go through. Try again in a minute.'

const CADENCE_SHORT: Record<Cadence, string> = {
  instant: 'Instant only',
  weekly: 'Weekly roundup',
  both: 'Instant + weekly',
}

// Every step is the same shape: one row (a field and a button, stacked on
// phones) and one line of small text under it. The row keeps one height
// across steps, so moving from email to code to done never shifts the page.
const ROW = 'flex min-h-[104px] flex-col gap-2 sm:min-h-12 sm:flex-row'
const LINE =
  'mt-1 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[14.5px]'
const QUIET_BASE =
  'inline-flex min-h-11 items-center font-[550] underline decoration-line-strong underline-offset-4 hover:text-violet'
const QUIET_BUTTON = `${QUIET_BASE} text-ink-soft`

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
// the token that comes back. The place and the cadence show as one line
// under the email field. "Change" opens the choices; `children` adds more
// choices there, like the home page's place picker.
export function AlertSignup({
  targets,
  cadence = 'both',
  allowCadenceChoice = false,
  scopeLabel,
  children,
  preferences,
  disabled = false,
  buttonLabel = 'Get alerts',
}: {
  targets: Array<FollowTarget>
  cadence?: Cadence
  allowCadenceChoice?: boolean
  scopeLabel?: string
  children?: React.ReactNode
  preferences?: React.ReactNode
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
  const [changing, setChanging] = useState(false)
  const active = allowCadenceChoice ? chosen : cadence
  const canChange = allowCadenceChoice || children !== undefined
  const id = useId()
  const question = targets[0]?.targetType === 'matter' ? targets[0] : null
  const summary = question
    ? `${questionUpdateNames(question.changes)} · ${CADENCE_SHORT[active]}`
    : null
  const emailInputRef = useRef<HTMLInputElement>(null)
  const codeInputRef = useRef<HTMLInputElement>(null)
  const confirmationRef = useRef<HTMLParagraphElement>(null)
  const movedRef = useRef(false)

  useEffect(() => {
    // Focus follows the step, but not on first load.
    if (!movedRef.current) return
    if (step.name === 'code') codeInputRef.current?.focus()
    if (step.name === 'email') emailInputRef.current?.focus()
    if (step.name === 'done') confirmationRef.current?.focus()
  }, [step])

  const goTo = (next: Step) => {
    movedRef.current = true
    setStep(next)
  }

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
      setChanging(false)
      goTo({ name: 'code', challengeId, targets: picks, cadence: how })
    } catch (caught) {
      setError(errorMessage(caught, SEND_FAILED))
    } finally {
      setBusy(false)
    }
  }

  const submitEmail = (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || disabled) return
    if (!EMAIL_PATTERN.test(email.trim())) {
      setError('Enter a valid email address.')
      return
    }
    void sendCode(targets, active)
  }

  const submitCode = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || step.name !== 'code') return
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
        goTo({ name: 'done', token: result.managementToken })
        return
      }
      if (result.status === 'wrong') {
        setError(
          `Wrong code. ${result.attemptsRemaining} ${result.attemptsRemaining === 1 ? 'try' : 'tries'} left.`,
        )
        return
      }
      setNeedsNewCode(true)
      setError(
        result.status === 'expired'
          ? 'That code expired.'
          : result.status === 'exhausted'
            ? 'Too many wrong tries.'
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
      <div
        className={preferences ? 'mt-5 text-left' : 'text-left'}
        role="status"
      >
        <div className={ROW}>
          <div className="flex flex-1 items-center gap-3 rounded-[var(--radius-control)] border border-line bg-surface px-4 py-3 sm:py-0">
            <span className="grid size-8 flex-none place-items-center rounded-full bg-verified-tint text-verified">
              <svg
                aria-hidden="true"
                className="size-4"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2.5"
                viewBox="0 0 16 16"
              >
                <path d="M3 8.5l3.2 3L13 4.5" />
              </svg>
            </span>
            <div className="min-w-0 leading-snug">
              <p
                className="text-base font-[650] text-ink"
                ref={confirmationRef}
                tabIndex={-1}
              >
                {question ? 'Your choices are saved.' : 'You are signed up.'}
              </p>
              <p className="text-[15px] text-ink-soft [overflow-wrap:anywhere]">
                {email.trim()}
              </p>
            </div>
          </div>
        </div>
        <div className={LINE}>
          {error ? (
            <p className="font-[550] text-alert" role="alert">
              {error}
            </p>
          ) : summary ? (
            <span className="text-ink-soft">{summary}</span>
          ) : (
            <span className="text-ink-soft">
              Questions? Reply to any alert.
            </span>
          )}
          <Link
            aria-label="Manage alerts"
            className={QUIET_BUTTON}
            params={{ token: step.token }}
            preload={false}
            to="/email/manage/$token"
          >
            {question ? 'Manage alerts' : 'Manage'}
          </Link>
        </div>
      </div>
    )
  }

  if (step.name === 'code') {
    const describedBy = [
      error && `${id}-code-error`,
      summary && preferences && `${id}-choices`,
      `${id}-code-note`,
    ]
      .filter(Boolean)
      .join(' ')
    return (
      <form className="text-left" onSubmit={submitCode}>
        {preferences ? (
          <div className="mt-4 mb-5">
            <p className="lede">Check your email for a six-digit code.</p>
            {summary && (
              <p className="mt-1 text-base font-semibold" id={`${id}-choices`}>
                {summary}
              </p>
            )}
          </div>
        ) : null}
        <label className="sr-only" htmlFor={`${id}-code`}>
          6-digit code from your email
        </label>
        <div className={ROW}>
          <input
            aria-describedby={describedBy}
            autoComplete="one-time-code"
            className={`field min-w-0 ${code ? 'font-[600] tracking-[0.28em] tabular-nums' : ''}`}
            id={`${id}-code`}
            inputMode="numeric"
            maxLength={6}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
            pattern="[0-9]{6}"
            placeholder="6-digit code"
            ref={codeInputRef}
            readOnly={busy}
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
        {error ? (
          <p
            className="mt-2 text-[14.5px] font-[550] text-alert"
            id={`${id}-code-error`}
            role="alert"
          >
            {error}
          </p>
        ) : null}
        <div className={LINE}>
          <p
            className="min-w-0 flex-1 text-ink-soft [overflow-wrap:anywhere]"
            id={`${id}-code-note`}
          >
            Sent to <span className="font-[600] text-ink">{email.trim()}</span>
          </p>
          <span className="flex flex-none">
            <button
              className={`${QUIET_BASE} ${needsNewCode ? 'text-violet' : 'text-ink-soft'}`}
              disabled={busy}
              onClick={() => void sendCode(step.targets, step.cadence)}
              type="button"
            >
              Resend
            </button>
            <button
              className={`${QUIET_BUTTON} min-w-11 justify-end`}
              disabled={busy}
              onClick={() => {
                setError(null)
                setNeedsNewCode(false)
                goTo({ name: 'email' })
              }}
              aria-label={question ? 'Edit email and choices' : 'Edit email'}
              type="button"
            >
              Edit
            </button>
          </span>
        </div>
      </form>
    )
  }

  const optionsId = `${id}-options`
  return (
    <>
      {preferences ? (
        <fieldset className="min-w-0" disabled={busy}>
          {preferences}
        </fieldset>
      ) : null}
      <form className="text-left" noValidate onSubmit={submitEmail}>
        <label
          className={
            question ? 'mt-5 mb-2 block text-base font-semibold' : 'sr-only'
          }
          htmlFor={`${id}-email`}
        >
          Email address
        </label>
        <div className={ROW}>
          <input
            aria-describedby={error ? `${id}-email-error` : undefined}
            autoComplete="email"
            readOnly={busy}
            className="field min-w-0"
            id={`${id}-email`}
            inputMode="email"
            onChange={(event) => {
              setEmail(event.target.value)
              if (error) setError(null)
            }}
            placeholder="you@example.com"
            ref={emailInputRef}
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
        <div className={LINE}>
          {error ? (
            <p
              className="font-[550] text-alert"
              id={`${id}-email-error`}
              role="alert"
            >
              {error}
            </p>
          ) : canChange ? (
            <p className="min-w-0 text-ink-soft" data-testid="alert-summary">
              {scopeLabel ? (
                <>
                  For <span className="font-[600] text-ink">{scopeLabel}</span>
                  {allowCadenceChoice ? ' · ' : null}
                </>
              ) : null}
              {allowCadenceChoice ? CADENCE_SHORT[active] : null}
            </p>
          ) : preferences ? (
            <span className="text-ink-soft">
              We’ll email you a six-digit code to confirm your address.
            </span>
          ) : (
            <span />
          )}
          {canChange ? (
            <button
              disabled={busy}
              aria-controls={optionsId}
              aria-expanded={changing}
              className={QUIET_BUTTON}
              onClick={() => setChanging((open) => !open)}
              type="button"
            >
              {changing ? 'Done' : 'Change'}
            </button>
          ) : null}
        </div>
        {canChange && changing ? (
          <div
            className="mt-2 grid gap-5 rounded-[12px] border border-line bg-surface p-4"
            id={optionsId}
          >
            {children}
            {allowCadenceChoice ? (
              <CadencePicker
                legend="How often"
                onChange={setChosen}
                showLegend
                value={chosen}
              />
            ) : null}
          </div>
        ) : null}
      </form>
    </>
  )
}
