import { Link } from '@tanstack/react-router'
import { useAction, useQuery } from 'convex/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { Icon } from '../../components/icon'
import { ExternalLink } from '../../components/external-link'
import { Spinner } from '../../components/spinner'
import { browserToken, errorMessage } from '../../lib/browser'
import { PLACE_LABELS } from '../../lib/labels'
import type { AskResult } from '../../lib/types'
import { plainQuote } from '../receipt/plain-quote'
import { receiptStartersFor } from '../receipt/receipt-starters'
import { trackerName } from '../tracker/tracker-name'
import { askTarget, scopeKey } from './conversation'
import type { Conversation, Focus, Turn } from './conversation'
import type { AskOptions } from './ask-provider'
import { BACKGROUND_NOTE, MAX_QUESTION, canAsk, parseQuestion } from './prefill'
import { STARTERS } from './starters'
import './ask.css'

function Answer({
  result,
  onToggle,
  follow,
  close,
}: {
  result: AskResult
  onToggle: () => void
  follow?: (focus: Focus) => void
  close?: () => void
}) {
  return (
    <>
      <p className="ask-answer">{result.answer}</p>
      {result.outcome === 'answered' && !result.citations.length && (
        <p className="ask-note">{BACKGROUND_NOTE}</p>
      )}
      {result.citations.length > 0 && (
        <div className="ask-proof">
          {result.citations.map(({ slug, headline, quote, pdfUrl }, index) => (
            <details onToggle={onToggle} key={(slug || pdfUrl) + index}>
              <summary>
                <Icon name="file" />
                <span>{headline}</span>
                <Icon name="down" />
              </summary>
              <blockquote>“{plainQuote(quote)}”</blockquote>
              <div className="ask-links">
                {slug && (
                  <Link to="/receipt/$slug" params={{ slug }} onClick={close}>
                    Read receipt
                  </Link>
                )}
                <ExternalLink href={pdfUrl}>
                  Official record
                  <Icon name="arrow" />
                </ExternalLink>
                {slug && follow && (
                  <button
                    type="button"
                    onClick={() => follow({ slug, headline })}
                  >
                    Ask about this receipt
                  </button>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
    </>
  )
}

function useScopeDetails(scope: AskOptions, open: boolean) {
  const receipt = useQuery(
    api.receipts.public.bySlug,
    open && scope.receiptSlug ? { slug: scope.receiptSlug } : 'skip',
  )
  const tracker = useQuery(
    api.trackers.bySlug,
    open && scope.trackerSlug ? { slug: scope.trackerSlug } : 'skip',
  )
  if (scope.receiptSlug) {
    return {
      title: receipt?.headline ?? 'This receipt',
      heading: 'Ask about this record',
      starters: receiptStartersFor(receipt ?? { category: 'other' }),
    }
  }
  if (scope.trackerSlug) {
    return {
      title: tracker ? trackerName(tracker) : 'This tracker',
      heading: 'Ask about this story',
      starters: [
        'What is the latest?',
        'How much money is involved?',
        'What happens next?',
      ],
    }
  }
  if (scope.place && scope.place !== 'louisiana') {
    const title = PLACE_LABELS[scope.place]
    return {
      title,
      heading: 'Ask about ' + title,
      starters: [
        'What did the parish budget for roads?',
        'What contracts are up for a vote?',
        'Who got the biggest tax breaks recently?',
      ],
    }
  }
  return {
    title: scope.place && PLACE_LABELS[scope.place],
    heading: scope.place
      ? 'Ask about state records'
      : 'Ask Louisiana public records',
    starters: STARTERS.slice(0, 3),
  }
}

const empty: Conversation = { draft: '', turns: [] }

export function AskChat({
  options,
  open,
  close,
  linkedQuestion,
  onLinkedSend,
  clearPlace,
}: {
  options: AskOptions
  open: boolean
  close: () => void
  linkedQuestion?: string
  onLinkedSend?: () => void
  clearPlace?: () => void
}) {
  const [cleared, setCleared] = useState<AskOptions>()
  const scope = options === cleared ? {} : options
  const key = scopeKey(scope)
  const [threads, setThreads] = useState<Partial<Record<string, Conversation>>>(
    {},
  )
  const { turns, draft, focus } = threads[key] ?? empty
  const last = turns.at(-1)
  const pending = !!last && !last.result && !last.error
  const input = useRef<HTMLTextAreaElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const chat = useRef<HTMLDivElement>(null)
  const [showJump, setShowJump] = useState(false)
  const busy = useRef(new Set<string>())
  const ask = useAction(api.ask.ask)
  const askTracker = useAction(api.ask.askAboutTracker)
  const askReceipt = useAction(api.ask.askAboutReceipt)
  const { title, heading, starters } = useScopeDetails(scope, open)

  // Capture the scope at send time. A reader may visit a second record
  // before the first answer arrives, or type the next question meanwhile.
  function update(change: (thread: Conversation) => Conversation) {
    setThreads((previous) => ({
      ...previous,
      [key]: change(previous[key] ?? empty),
    }))
  }
  async function send(text: string, retry?: Turn) {
    const question = text.trim()
    if (!canAsk(question) || busy.current.has(key)) return
    busy.current.add(key)
    const turn: Turn = { question, focus: retry ? retry.focus : focus }
    update((thread) => ({
      ...thread,
      draft: !retry && thread.draft.trim() === question ? '' : thread.draft,
      turns: [...(retry ? thread.turns.slice(0, -1) : thread.turns), turn],
    }))
    function finish(value: Partial<Turn>) {
      update((thread) => ({
        ...thread,
        turns: thread.turns.map((t) =>
          t === turn ? { ...turn, ...value } : t,
        ),
      }))
    }
    try {
      const target = askTarget(scope, turn.focus)
      const args = { question, browserToken: browserToken() }
      const result = target.receiptSlug
        ? await askReceipt({ ...args, receiptSlug: target.receiptSlug })
        : target.trackerSlug
          ? await askTracker({ ...args, trackerSlug: target.trackerSlug })
          : await ask({ ...args, jurisdictionSlug: target.jurisdictionSlug })
      finish({ result })
    } catch (error) {
      finish({
        error: errorMessage(
          error,
          'Ask could not reach the records. Try again.',
        ),
      })
    } finally {
      busy.current.delete(key)
    }
  }

  const linked = useRef<string | null>(null)
  useEffect(() => {
    const text = parseQuestion(linkedQuestion ?? options.question)
    if (!text) {
      linked.current = null
      return
    }
    if (linkedQuestion && canAsk(text)) {
      const id = key + '|' + text
      if (linked.current === id) return
      linked.current = id
      void send(text)
      onLinkedSend?.()
    } else update((thread) => ({ ...thread, draft: text }))
  }, [options, linkedQuestion])

  // A new question follows the conversation. When an answer arrives, keep
  // its first line in view, unless the reader has already scrolled back.
  function jump() {
    const list = viewport.current
    if (list) list.scrollTop = list.scrollHeight
  }
  function measure() {
    const list = viewport.current
    if (list)
      setShowJump(list.scrollHeight - list.scrollTop - list.clientHeight > 60)
  }
  function sizeEditor() {
    const editor = input.current!
    editor.style.height = 'auto'
    editor.style.height = editor.scrollHeight + 'px'
  }
  useLayoutEffect(() => {
    if (open) sizeEditor()
  }, [open, draft])
  useLayoutEffect(() => {
    if (!open) return
    const list = viewport.current!
    const frame = chat.current!
    function resize() {
      const v = window.visualViewport
      if (v && v.scale === 1) {
        frame.style.height = v.height + 'px'
        frame.style.top = v.offsetTop + 'px'
      }
      sizeEditor()
      measure()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(list)
    const v = window.visualViewport
    v?.addEventListener('resize', resize)
    v?.addEventListener('scroll', resize)
    return () => {
      observer.disconnect()
      v?.removeEventListener('resize', resize)
      v?.removeEventListener('scroll', resize)
    }
  }, [open])
  useLayoutEffect(() => {
    if (!open) return
    const list = viewport.current!
    const newest = list.lastElementChild
    if (!last) list.scrollTop = 0
    else if (pending) jump()
    else if (newest && !showJump)
      list.scrollTop = Math.min(
        list.scrollHeight,
        newest.getBoundingClientRect().top -
          list.getBoundingClientRect().top +
          list.scrollTop -
          12,
      )
    measure()
  }, [last, open, key])

  function follow(receiptFocus: Focus) {
    update((thread) => ({ ...thread, focus: receiptFocus }))
    input.current?.focus({ preventScroll: true })
  }
  function removeScope() {
    if (focus) update((thread) => ({ ...thread, focus: undefined }))
    else {
      setCleared(options)
      clearPlace?.()
      setThreads((prev) => {
        const all = prev.all ?? empty
        return {
          ...prev,
          all: { ...all, focus: undefined, draft: all.draft || draft },
        }
      })
    }
    input.current?.focus({ preventScroll: true })
  }
  return (
    <div className="ask-chat" ref={chat}>
      <div className="ask-head">
        <img alt="" src="/brand/pelican-320.webp" width="30" height="30" />
        <strong tabIndex={-1} className="outline-none">
          Ask Public Parish
        </strong>
        {turns.length > 0 && (
          <button
            disabled={pending}
            className="ask-icon"
            aria-label="New chat"
            title="New chat"
            type="button"
            onClick={() => {
              update(() => empty)
              input.current?.focus()
            }}
          >
            <Icon name="plus" />
          </button>
        )}
        <button
          className="ask-icon"
          type="button"
          aria-label="Close Ask"
          onClick={close}
        >
          <Icon name="close" />
        </button>
      </div>
      <div
        className="ask-log"
        ref={viewport}
        onScroll={measure}
        role="log"
        aria-label="Conversation"
        aria-live="polite"
      >
        {!turns.length && (
          <div className="ask-welcome">
            <h1>{heading}</h1>
            <p>
              {scope.receiptSlug || scope.trackerSlug
                ? title
                : 'Check a bill, a budget or a tax break against the official records.'}
            </p>
            <div className="ask-starters">
              {starters.map((prompt) => (
                <button
                  type="button"
                  key={prompt}
                  onClick={() => void send(prompt)}
                >
                  {prompt}
                  <Icon name="go" />
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((turn, index) => (
          <div key={index} className="ask-turn">
            <div className="ask-question">
              {turn.focus && <span>{turn.focus.headline}</span>}
              {turn.question}
            </div>
            {turn.result ? (
              <Answer
                result={turn.result}
                onToggle={measure}
                follow={scope.receiptSlug ? undefined : follow}
                close={clearPlace ? undefined : close}
              />
            ) : turn.error ? (
              <p role="alert" className="ask-note">
                {turn.error}
              </p>
            ) : (
              <div className="ask-check" data-testid="ask-pending">
                <Spinner />
                Checking official records…
              </div>
            )}
            {turn === last &&
              (turn.error || turn.result?.outcome === 'failed') && (
                <button
                  className="ask-retry"
                  type="button"
                  onClick={() => void send(turn.question, turn)}
                >
                  Try again
                </button>
              )}
          </div>
        ))}
      </div>
      <div className="ask-dock">
        {showJump && turns.length > 0 && (
          <button
            className="ask-jump ask-icon"
            type="button"
            aria-label="Jump to latest"
            onClick={jump}
          >
            <Icon name="go" />
          </button>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (matchMedia('(pointer:fine)').matches)
              input.current?.focus({ preventScroll: true })
            else input.current?.blur()
            void send(draft)
          }}
        >
          {(focus || title) && (
            <button
              type="button"
              className="ask-scope"
              onClick={removeScope}
              aria-label={
                focus ? 'Remove follow-up receipt' : 'Ask all of Louisiana'
              }
              title={focus?.headline ?? title}
            >
              <Icon
                name={
                  scope.place &&
                  !focus &&
                  !scope.receiptSlug &&
                  !scope.trackerSlug
                    ? 'pin'
                    : 'file'
                }
              />
              <span>{focus?.headline ?? title}</span>
              <Icon name="close" />
            </button>
          )}
          <div className="ask-compose">
            <textarea
              rows={1}
              maxLength={MAX_QUESTION}
              ref={input}
              value={draft}
              aria-label="Your question"
              placeholder={
                focus || scope.receiptSlug
                  ? 'Ask about this record…'
                  : scope.trackerSlug
                    ? 'Ask about this story…'
                    : 'Ask a question…'
              }
              onChange={(event) => {
                const value = event.target.value
                update((thread) => ({ ...thread, draft: value }))
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  (event.ctrlKey ||
                    event.metaKey ||
                    matchMedia('(pointer:fine)').matches)
                ) {
                  event.preventDefault()
                  void send(draft)
                }
              }}
            />
            <button
              className="ask-send"
              aria-label={pending ? 'Asking' : 'Ask'}
              aria-busy={pending}
              type="submit"
              disabled={!canAsk(draft) || pending}
            >
              {pending ? <Spinner /> : <Icon name="go" />}
            </button>
          </div>
          {draft.length >= MAX_QUESTION - 40 && (
            <div className="ask-count">
              {draft.length} / {MAX_QUESTION}
            </div>
          )}
        </form>
      </div>
    </div>
  )
}
