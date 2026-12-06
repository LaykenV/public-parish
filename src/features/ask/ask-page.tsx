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
      <p className="mt-3 font-serif text-[18px] leading-[1.55] text-ink-soft">
        Answers come only from checked receipts. Each one links the receipt and
        the official PDF.
      </p>
      <form
        className="mt-6"
        onSubmit={(event) => {
          event.preventDefault()
          void run(question)
        }}
      >
        <label className="block font-bold" htmlFor={`${id}-question`}>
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
          <p className="mt-2 font-semibold text-alert" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      <div className="mt-4 flex flex-wrap gap-2">
        {STARTERS.map((starter) => (
          <button
            className="min-h-11 border-[1.5px] border-ink px-3 py-2 text-left text-[15px] font-semibold"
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
      <div aria-live="polite" className="mt-8">
        {pending ? (
          <div className="section-head">
            <p className="text-[19px] font-extrabold">{pending}</p>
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
    <section className="section-head mt-8 first:mt-0">
      <h2 className="text-[19px] leading-snug font-extrabold">
        {turn.question}
      </h2>
      <p className="reading mt-2 whitespace-pre-line">{result.answer}</p>
      {result.outcome === 'answered' && result.citations.length > 0 ? (
        <>
          <h3 className="label mt-6">Receipts used</h3>
          <ul className="mt-2">
            {result.citations.map((citation) => (
              <li className="border-t border-rule py-4" key={citation.slug}>
                <Link
                  className="text-[17px] font-extrabold"
                  params={{ slug: citation.slug }}
                  to="/receipt/$slug"
                >
                  {citation.headline}
                </Link>
                <blockquote className="mt-2 border-l-[3px] border-ink pl-4 font-serif text-[17px] leading-[1.55] italic [overflow-wrap:anywhere]">
                  “{citation.quote}”
                </blockquote>
                <ExternalLink
                  className="mt-2 inline-flex min-h-11 items-center font-bold"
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
