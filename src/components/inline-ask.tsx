import { Link } from '@tanstack/react-router'
import { useId, useState } from 'react'

import { BACKGROUND_NOTE } from '../features/ask/prefill'
import { plainQuote } from '../features/receipt/plain-quote'
import { errorMessage } from '../lib/browser'
import type { AskResult } from '../lib/types'
import { AskButton, AskPending } from './ask-button'
import { ExternalLink } from './external-link'

// A small Ask box for one receipt or one tracker. The caller runs the
// question; this shows starters, the field, and the latest answer with
// the passage and the official PDF it rests on.
export function InlineAsk({
  title,
  lede,
  starters,
  onAsk,
  linkReceipts,
}: {
  title: string
  lede: string
  starters: Array<string>
  onAsk: (question: string) => Promise<AskResult>
  // On a tracker page each answer links to the receipts it used. On a
  // receipt page the one receipt is the page itself.
  linkReceipts: boolean
}) {
  const [question, setQuestion] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [answer, setAnswer] = useState<{
    question: string
    result: AskResult
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const id = useId()

  const run = async (text: string) => {
    const trimmed = text.trim()
    if (trimmed.length < 3 || pending) return
    setPending(trimmed)
    setError(null)
    try {
      const result = await onAsk(trimmed)
      setAnswer({ question: trimmed, result })
      setQuestion('')
    } catch (caught) {
      setError(errorMessage(caught, 'Ask did not answer. Try again later.'))
    } finally {
      setPending(null)
    }
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="mt-12 border-t border-line pt-10"
      data-testid="inline-ask"
    >
      <h2 className="title-section" id={`${id}-title`}>
        {title}
      </h2>
      <p className="mt-1 text-[16px] text-ink-soft">{lede}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        {starters.map((starter) => (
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
      <form
        className="mt-4"
        onSubmit={(event) => {
          event.preventDefault()
          void run(question)
        }}
      >
        <label className="sr-only" htmlFor={`${id}-question`}>
          Your question
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            className="field"
            id={`${id}-question`}
            maxLength={300}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Type a question"
            value={question}
          />
          <AskButton
            busy={pending !== null}
            disabled={question.trim().length < 3}
          />
        </div>
        {error ? (
          <p className="mt-2 text-[15px] font-[550] text-alert" role="alert">
            {error}
          </p>
        ) : null}
      </form>
      <div aria-live="polite">
        {pending ? (
          <div className="mt-6 rounded-[12px] bg-surface p-4 sm:p-5">
            <AskPending
              label="Checking the official record…"
              question={pending}
            />
          </div>
        ) : answer ? (
          <Answer
            linkReceipts={linkReceipts}
            question={answer.question}
            result={answer.result}
          />
        ) : null}
      </div>
    </section>
  )
}

function Answer({
  question,
  result,
  linkReceipts,
}: {
  question: string
  result: AskResult
  linkReceipts: boolean
}) {
  const answered = result.outcome === 'answered'
  return (
    <div
      className={`mt-6 rounded-[12px] p-4 sm:p-5 ${answered ? 'bg-violet-tint' : 'bg-surface'}`}
    >
      <p className="text-[16px] font-[650]">{question}</p>
      <p className="reading mt-2 whitespace-pre-line">{result.answer}</p>
      {answered && result.citations.length === 0 ? (
        <p className="mt-3 text-[15px] text-ink-soft">{BACKGROUND_NOTE}</p>
      ) : null}
      {answered
        ? result.citations.map((citation) => (
            <div className="mt-4" key={citation.slug || citation.pdfUrl}>
              {linkReceipts && citation.slug ? (
                <Link
                  className="text-[16px] leading-snug font-[650]"
                  params={{ slug: citation.slug }}
                  to="/receipt/$slug"
                >
                  {citation.headline}
                </Link>
              ) : linkReceipts ? (
                <p className="text-[16px] leading-snug font-[650]">
                  {citation.headline}
                </p>
              ) : null}
              <blockquote className="mt-1 border-l-2 border-violet-line pl-3 text-[15px] leading-[1.6] text-ink-soft [overflow-wrap:anywhere]">
                “{plainQuote(citation.quote)}”
              </blockquote>
              <ExternalLink
                className="mt-1 inline-flex min-h-11 items-center text-[15px] font-[600]"
                href={citation.pdfUrl}
              >
                Open Official PDF
              </ExternalLink>
            </div>
          ))
        : null}
    </div>
  )
}
