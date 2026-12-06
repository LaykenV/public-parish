import { Link } from '@tanstack/react-router'
import { useAction } from 'convex/react'
import { useId, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { ExternalLink } from '../../components/external-link'
import { PageTitle } from '../../components/section'
import { browserToken, errorMessage } from '../../lib/browser'
import type { AskResult } from '../../lib/types'

const STARTERS = [
  'Who got the biggest ITEP tax breaks recently?',
  'Why are Louisiana electric bills going up?',
  'Latest parish audit findings?',
  "What's happening in Lafayette Parish this month?",
]

type Turn = { id: number; question: string; result: AskResult }

export function AskPage() {
  const ask = useAction(api.ask.ask)
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<Array<Turn>>([])
  const [pending, setPending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const id = useId()

  const run = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || pending) return
    setPending(trimmed)
    setError(null)
    try {
      const result = await ask({
        question: trimmed,
        browserToken: browserToken(),
      })
      setTurns((current) => [
        { id: Date.now(), question: trimmed, result },
        ...current,
      ])
      setQuestion('')
    } catch (caught) {
      setError(errorMessage(caught, 'Ask did not answer. Try again later.'))
    } finally {
      setPending(null)
    }
  }

  return (
    <>
      <PageTitle>Ask Louisiana public records</PageTitle>
      <p className="lede mt-3">Answers come only from checked receipts.</p>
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
            maxLength={300}
            onChange={(event) => setQuestion(event.target.value)}
            value={question}
          />
          <button
            className="btn btn-primary flex-none"
            disabled={pending !== null || question.trim().length < 3}
            type="submit"
          >
            Ask
          </button>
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
      <div aria-live="polite" className="mt-10 grid gap-6">
        {pending ? (
          <div className="card p-5 sm:p-6">
            <p className="text-[19px] leading-snug font-[650] tracking-[-0.015em]">
              {pending}
            </p>
            <p className="reading mt-2 text-ink-soft">Checking the receipts.</p>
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
  return (
    <section className="card p-5 sm:p-6">
      <h2 className="text-[19px] leading-snug font-[650] tracking-[-0.015em]">
        {turn.question}
      </h2>
      <p className="reading mt-2 whitespace-pre-line">{result.answer}</p>
      {result.outcome === 'answered' && result.citations.length > 0 ? (
        <>
          <h3 className="eyebrow mt-6">Receipts used</h3>
          <ul className="mt-2 grid gap-3">
            {result.citations.map((citation) => (
              <li className="rounded-[12px] bg-surface p-4" key={citation.slug}>
                <Link
                  className="text-[17px] leading-snug font-[650]"
                  params={{ slug: citation.slug }}
                  to="/receipt/$slug"
                >
                  {citation.headline}
                </Link>
                <blockquote className="mt-2 text-[16px] leading-[1.6] text-ink-soft [overflow-wrap:anywhere]">
                  “{citation.quote}”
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
