import { useMutation, useQuery } from 'convex/react'
import { useEffect, useId, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { browserToken, errorMessage, randomHex } from '../../lib/browser'
import { CONTACT_EMAIL } from '../../lib/labels'

const PROBLEMS = [
  ['wrong_fact', 'A fact is wrong'],
  ['wrong_dollar_amount', 'A dollar amount is wrong'],
  ['broken_citation', 'A quote or link is wrong'],
  ['newer_document', 'A newer document changes this'],
  ['other', 'Something else'],
] as const
type Problem = (typeof PROBLEMS)[number][0]

// Matches the limits in convex/sourceReports/reports.ts.
const MIN_DESCRIPTION = 10
const MAX_DESCRIPTION = 2_000

// Native <dialog>. Each open gets a fresh submission id, so a retry of the
// same report is not counted twice.
export function ReportDialog({
  receiptSlug,
  onClose,
}: {
  receiptSlug: string
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const availability = useQuery(api.sourceReports.reports.availability)
  const submit = useMutation(api.sourceReports.reports.submit)
  const [submissionId] = useState(() => randomHex(16))
  const [problem, setProblem] = useState<Problem>('wrong_fact')
  const [description, setDescription] = useState('')
  const [officialUrl, setOfficialUrl] = useState('')
  const [replyEmail, setReplyEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const id = useId()

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  const send = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await submit({
        submissionId,
        browserToken: browserToken(),
        category: problem,
        receiptSlug,
        description: description.trim(),
        ...(officialUrl.trim() ? { officialUrl: officialUrl.trim() } : {}),
        ...(replyEmail.trim() ? { replyEmail: replyEmail.trim() } : {}),
      })
      setSent(true)
    } catch (caught) {
      setError(
        errorMessage(
          caught,
          'That did not send. Check the fields and try again.',
        ),
      )
    } finally {
      setBusy(false)
    }
  }

  const length = description.trim().length
  return (
    <dialog
      aria-labelledby={`${id}-title`}
      className="m-auto w-[calc(100%-32px)] max-w-[560px] rounded-(--radius-card) border border-line bg-canvas p-6 text-ink shadow-(--shadow-lift) backdrop:bg-ink/40"
      onClose={onClose}
      ref={dialog}
    >
      <h2 className="title-section" id={`${id}-title`}>
        Report an error
      </h2>
      {sent ? (
        <p className="mt-4 text-[17px] font-[600] text-verified" role="status">
          Sent. Thank you.
        </p>
      ) : availability?.available === false ? (
        <p className="reading mt-4">
          The report form is off right now. Email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> instead.
        </p>
      ) : (
        <form className="mt-4 space-y-4" onSubmit={send}>
          <fieldset>
            <legend className="text-[15px] font-[600]">What is wrong?</legend>
            <div className="mt-2 grid gap-2">
              {PROBLEMS.map(([value, label]) => (
                <label className="choice min-h-12 text-[16px]" key={value}>
                  <input
                    checked={problem === value}
                    name={`${id}-problem`}
                    onChange={() => setProblem(value)}
                    type="radio"
                    value={value}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label
              className="block text-[15px] font-[600]"
              htmlFor={`${id}-description`}
            >
              Tell us what you found
            </label>
            <textarea
              className="field mt-1 min-h-32"
              id={`${id}-description`}
              maxLength={MAX_DESCRIPTION}
              minLength={MIN_DESCRIPTION}
              onChange={(event) => setDescription(event.target.value)}
              required
              value={description}
            />
            <p className="mt-1 text-[14px] text-ink-soft">
              {MIN_DESCRIPTION} to {MAX_DESCRIPTION.toLocaleString('en-US')}{' '}
              characters. {length} so far.
            </p>
          </div>
          <div>
            <label
              className="block text-[15px] font-[600]"
              htmlFor={`${id}-url`}
            >
              Link to the official document (optional)
            </label>
            <input
              className="field mt-1"
              id={`${id}-url`}
              inputMode="url"
              onChange={(event) => setOfficialUrl(event.target.value)}
              type="url"
              value={officialUrl}
            />
          </div>
          <div>
            <label
              className="block text-[15px] font-[600]"
              htmlFor={`${id}-email`}
            >
              Your email for a reply (optional)
            </label>
            <input
              autoComplete="email"
              className="field mt-1"
              id={`${id}-email`}
              onChange={(event) => setReplyEmail(event.target.value)}
              type="email"
              value={replyEmail}
            />
          </div>
          {error ? (
            <p className="text-[15px] font-[550] text-alert" role="alert">
              {error}
            </p>
          ) : null}
          <button
            className="btn btn-primary w-full sm:w-auto"
            disabled={busy || length < MIN_DESCRIPTION}
            type="submit"
          >
            {busy ? 'Sending' : 'Send report'}
          </button>
        </form>
      )}
      <button
        className="btn btn-secondary mt-4 w-full sm:w-auto"
        onClick={() => dialog.current?.close()}
        type="button"
      >
        Close
      </button>
    </dialog>
  )
}
