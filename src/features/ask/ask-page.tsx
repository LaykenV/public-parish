import { Link, useNavigate } from '@tanstack/react-router'
import { useAction } from 'convex/react'
import { useEffect, useId, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import type { JurisdictionSlug } from '../../../convex/validators'
import { AskButton, AskPending } from '../../components/ask-button'
import { ExternalLink } from '../../components/external-link'
import { PageTitle } from '../../components/section'
import { browserToken, errorMessage } from '../../lib/browser'
import { PLACE_LABELS } from '../../lib/labels'
import type { AskResult } from '../../lib/types'
import { plainQuote } from '../receipt/plain-quote'
import { BACKGROUND_NOTE, MAX_QUESTION, canAsk } from './prefill'
import { STARTERS } from './starters'

type Turn = { id: number; question: string; result: AskResult }

export function AskPage({
  linkedQuestion,
  place,
}: {
  // The ?q= question from a link, such as the Ask bar on the home page. It
  // fills the box and, when it is long enough to ask, runs once.
  linkedQuestion?: string
  // The ?place= filter. Answers then come from that place's receipts only.
  place?: JurisdictionSlug
}) {
  const ask = useAction(api.ask.ask)
  const navigate = useNavigate()
  const [question, setQuestion] = useState(linkedQuestion ?? '')
  const [turns, setTurns] = useState<Array<Turn>>([])
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const id = useId()
  // True while a question is out, for callers that hold an old `pending`.
  const busy = useRef(false)
  // The linked question that already ran, so it never runs twice.
  const asked = useRef<string | null>(null)

  const run = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || busy.current) return
    busy.current = true
    setPending(trimmed)
    setError(null)
    try {
      const result = await ask({
        question: trimmed,
        browserToken: browserToken(),
        ...(place ? { jurisdictionSlug: place } : {}),
      })
      setTurns((current) => [
        { id: Date.now(), question: trimmed, result },
        ...current,
      ])
      // Keep whatever the reader typed while this one was out.
      setQuestion((current) => (current.trim() === trimmed ? '' : current))
    } catch (caught) {
      setError(errorMessage(caught, 'Ask did not answer. Try again later.'))
    } finally {
      busy.current = false
      setPending(null)
    }
  }

  // Ask the linked question once. React StrictMode runs an effect twice on
  // mount, and the ref keeps the second pass from asking again.
  useEffect(() => {
    if (!linkedQuestion || !canAsk(linkedQuestion)) return
    const key = `${linkedQuestion}|${place ?? ''}`
    if (asked.current === key) return
    asked.current = key
    setQuestion(linkedQuestion)
    void run(linkedQuestion)
    // `run` reads `place`, so this pass holds the right one.
  }, [linkedQuestion, place])

  return (
    <>
      <PageTitle>Ask Louisiana public records</PageTitle>
      <p className="lede mt-3">
        Answers come only from official records on file.
      </p>
      {place ? (
        <p className="mt-6 flex flex-wrap items-center justify-between gap-x-3 rounded-(--radius-control) bg-violet-tint py-0.5 pr-2 pl-4 text-[15px]">
          <span className="flex min-h-11 items-center font-[620] text-violet-deep">
            Answering from{' '}
            {place === 'louisiana' ? 'statewide' : PLACE_LABELS[place]} receipts
          </span>
          <button
            className="link-quiet px-2 text-violet-deep decoration-violet-line hover:text-violet-deep hover:decoration-current"
            // The question leaves the link too, so it is not asked again.
            onClick={() => void navigate({ to: '/ask', replace: true })}
            type="button"
          >
            Ask all of Louisiana
          </button>
        </p>
      ) : null}
      <form
        className="mt-8"
        onSubmit={(event) => {
          event.preventDefault()
          void run(question)
        }}
      >
        <label
          className="block text-[15px] font-[600]"
          htmlFor={`${id}-question`}
        >
          Your question
        </label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input
            className="field"
            id={`${id}-question`}
            maxLength={MAX_QUESTION}
            onChange={(event) => setQuestion(event.target.value)}
            value={question}
          />
          <AskButton busy={pending !== null} disabled={!canAsk(question)} />
        </div>
        {error ? (
          <p className="mt-2 text-[15px] font-[550] text-alert" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      <div className="mt-5 flex flex-wrap gap-2">
        {STARTERS.map((starter) => (
          <button
            className="pill h-auto max-w-full shrink rounded-[18px] py-2 text-left whitespace-normal"
            disabled={pending !== null}
            key={starter}
            onClick={() => {
              setQuestion(starter)
              void run(starter)
            }}
            type="button"
          >
            {starter}
          </button>
        ))}
      </div>
      <div aria-live="polite" className="mt-10">
        {pending ? (
          <div className="border-t border-line pt-6 pb-8">
            <AskPending label="Checking official records…" question={pending} />
          </div>
        ) : null}
        {turns.map((turn) => (
          <AskTurn key={turn.id} turn={turn} />
        ))}
      </div>
    </>
  )
}

function AskTurn({ turn }: { turn: Turn }) {
  const { result } = turn
  const answered = result.outcome === 'answered'
  return (
    <section className="border-t border-line pt-6 pb-8">
      <h2 className="text-[19px] leading-snug font-[650] tracking-[-0.015em]">
        {turn.question}
      </h2>
      <p
        className={`reading mt-2 whitespace-pre-line ${answered ? '' : 'text-ink-soft'}`}
      >
        {result.answer}
      </p>
      {answered && result.citations.length === 0 ? (
        <p className="mt-3 text-[15px] text-ink-soft">{BACKGROUND_NOTE}</p>
      ) : null}
      {answered && result.citations.length > 0 ? (
        <>
          <h3 className="eyebrow mt-6">Receipts used</h3>
          <ul className="mt-3 grid gap-5">
            {result.citations.map((citation) => (
              <li key={citation.slug || citation.pdfUrl}>
                {citation.slug ? (
                  <Link
                    className="text-[17px] leading-snug font-[650]"
                    params={{ slug: citation.slug }}
                    to="/receipt/$slug"
                  >
                    {citation.headline}
                  </Link>
                ) : (
                  <p className="text-[17px] leading-snug font-[650]">
                    {citation.headline}
                  </p>
                )}
                <blockquote className="mt-2 border-l-2 border-violet-line pl-3 text-[16px] leading-[1.6] text-ink-soft [overflow-wrap:anywhere]">
                  “{plainQuote(citation.quote)}”
                </blockquote>
                <ExternalLink
                  className="mt-1 inline-flex min-h-11 items-center text-[15px] font-[600]"
                  href={citation.pdfUrl}
                >
                  Open Official PDF
                </ExternalLink>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}
