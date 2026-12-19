import { Link } from '@tanstack/react-router'
import { useAction, useQuery } from 'convex/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { api } from '../../../convex/_generated/api'
import { Icon } from '../../components/icon'
import { ExternalLink } from '../../components/external-link'
import { Spinner } from '../../components/spinner'
import { browserToken, errorMessage } from '../../lib/browser'
import { PLACE_LABELS } from '../../lib/labels'
import { answerForDay } from '../../lib/receipt-display'
import { useChicagoDay } from '../../lib/use-chicago-day'
import type { AskResult } from '../../lib/types'
import { plainQuote } from '../receipt/plain-quote'
import { receiptStartersFor } from '../receipt/receipt-starters'
import { trackerName } from '../tracker/tracker-name'
import { askTarget, scopeKey } from './conversation'
import type { Focus, Turn } from './conversation'
import type { AskOptions } from './ask-provider'
import { BACKGROUND_NOTE, MAX_QUESTION, canAsk } from './prefill'
import { STARTERS } from './starters'
import { readAskViewport } from './viewport'
import './ask.css'

type AskFocus = Focus & { isMatter?: boolean }
type AskTurn = Omit<Turn, 'focus'> & { focus?: AskFocus }
type AskConversation = {
  draft: string
  turns: AskTurn[]
  focus?: AskFocus
}

function isMatterCitationUrl(url: string): boolean {
  if (url.startsWith('/matter/')) return true
  try {
    return new URL(url).pathname.startsWith('/matter/')
  } catch {
    return false
  }
}

function askScopeKey(options: AskOptions): string {
  if (options.matterSlug) return 'matter:' + options.matterSlug
  return scopeKey(options)
}

function Answer({
  result,
  onToggle,
  follow,
  close,
}: {
  result: AskResult
  onToggle: () => void
  follow?: (focus: AskFocus) => void
  close?: () => void
}) {
  const today = useChicagoDay()
  return (
    <>
      <p className="ask-answer">{answerForDay(result, today)}</p>
      {result.outcome === 'answered' && !result.citations.length && (
        <p className="ask-note">{BACKGROUND_NOTE}</p>
      )}
      {result.citations.length > 0 && (
        <div className="ask-proof">
          {result.citations.map(
            (
              { slug, headline, quote, pdfUrl, receiptUrl, locator },
              index,
            ) => {
              const isMatter = isMatterCitationUrl(receiptUrl)
              const cleanLocator =
                locator && locator.trim().toLowerCase() !== 'not stated'
                  ? locator.trim()
                  : null
              return (
                <details onToggle={onToggle} key={(slug || pdfUrl) + index}>
                  <summary>
                    <Icon name="file" />
                    <span>{headline}</span>
                    <Icon name="down" />
                  </summary>
                  {quote && <blockquote>“{plainQuote(quote)}”</blockquote>}
                  {cleanLocator && <p className="ask-note">{cleanLocator}</p>}
                  <div className="ask-links">
                    {slug &&
                      (isMatter ? (
                        <Link
                          to="/matter/$slug"
                          params={{ slug }}
                          onClick={close}
                        >
                          Read matter
                        </Link>
                      ) : (
                        <Link
                          to="/receipt/$slug"
                          params={{ slug }}
                          onClick={close}
                        >
                          Read receipt
                        </Link>
                      ))}
                    <ExternalLink href={pdfUrl}>
                      Official record
                      <Icon name="arrow" />
                    </ExternalLink>
                    {slug &&
                      (isMatter ? (
                        <Link
                          to="/matter/$slug"
                          params={{ slug }}
                          hash="correction"
                          onClick={close}
                        >
                          Report an error
                        </Link>
                      ) : (
                        <Link
                          to="/receipt/$slug"
                          params={{ slug }}
                          hash="correction"
                          onClick={close}
                        >
                          Report an error
                        </Link>
                      ))}
                    {slug && follow && (
                      <button
                        type="button"
                        onClick={() => follow({ slug, headline, isMatter })}
                      >
                        {isMatter
                          ? 'Ask about this record'
                          : 'Ask about this receipt'}
                      </button>
                    )}
                  </div>
                </details>
              )
            },
          )}
        </div>
      )}
    </>
  )
}

function useScopeDetails(scope: AskOptions, open: boolean) {
  const matterDetail = useQuery(
    api.v3.public.getMatterBySlug,
    open && scope.matterSlug ? { slug: scope.matterSlug } : 'skip',
  )
  const receipt = useQuery(
    api.receipts.public.bySlug,
    open && scope.receiptSlug ? { slug: scope.receiptSlug } : 'skip',
  )
  const tracker = useQuery(
    api.trackers.bySlug,
    open && scope.trackerSlug ? { slug: scope.trackerSlug } : 'skip',
  )
  if (scope.matterSlug) {
    return {
      title: matterDetail?.matter.title ?? 'This record',
      heading: 'Ask about this record',
      starters: receiptStartersFor(
        matterDetail?.matter ?? { category: 'other' },
      ),
    }
  }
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

const empty: AskConversation = { draft: '', turns: [] }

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
  const key = askScopeKey(scope)
  const [threads, setThreads] = useState<
    Partial<Record<string, AskConversation>>
  >({})
  const { turns, draft, focus } = threads[key] ?? empty
  const last = turns.at(-1)
  const pending = !!last && !last.result && !last.error
  const input = useRef<HTMLTextAreaElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const chat = useRef<HTMLDivElement>(null)
  const hasTurns = useRef(false)
  hasTurns.current = turns.length > 0
  const [showJump, setShowJump] = useState(false)
  const busy = useRef(new Set<string>())
  const ask = useAction(api.ask.ask)
  const askTracker = useAction(api.ask.askAboutTracker)
  const askReceipt = useAction(api.ask.askAboutReceipt)
  const { title, heading, starters } = useScopeDetails(scope, open)

  // Capture the scope at send time. A reader may visit a second record
  // before the first answer arrives, or type the next question meanwhile.
  function update(change: (thread: AskConversation) => AskConversation) {
    setThreads((previous) => ({
      ...previous,
      [key]: change(previous[key] ?? empty),
    }))
  }
  async function send(text: string, retry?: AskTurn) {
    const question = text.trim()
    if (!canAsk(question) || busy.current.has(key)) return
    busy.current.add(key)
    const turn: AskTurn = { question, focus: retry ? retry.focus : focus }
    update((thread) => ({
      ...thread,
      draft: !retry && thread.draft.trim() === question ? '' : thread.draft,
      turns: [...(retry ? thread.turns.slice(0, -1) : thread.turns), turn],
    }))
    function finish(value: Partial<AskTurn>) {
      update((thread) => ({
        ...thread,
        turns: thread.turns.map((t) =>
          t === turn ? { ...turn, ...value } : t,
        ),
      }))
    }
    try {
      const args = { question, browserToken: browserToken() }
      let result: AskResult
      if (turn.focus?.slug) {
        result = turn.focus.isMatter
          ? await ask({ ...args, matterSlug: turn.focus.slug })
          : await askReceipt({ ...args, receiptSlug: turn.focus.slug })
      } else if (scope.matterSlug) {
        result = await ask({ ...args, matterSlug: scope.matterSlug })
      } else {
        const target = askTarget(scope)
        result = target.receiptSlug
          ? await askReceipt({ ...args, receiptSlug: target.receiptSlug })
          : target.trackerSlug
            ? await askTracker({ ...args, trackerSlug: target.trackerSlug })
            : await ask({ ...args, jurisdictionSlug: target.jurisdictionSlug })
      }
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
    const text = linkedQuestion
    if (!text) {
      linked.current = null
      return
    }
    if (canAsk(text)) {
      const id = key + '|' + text
      if (linked.current === id) return
      linked.current = id
      void send(text)
      onLinkedSend?.()
    } else update((thread) => ({ ...thread, draft: text }))
  }, [key, linkedQuestion])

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
    const host = frame.closest<HTMLElement>('.ask-drawer, .ask-page') ?? frame
    let raf = 0
    let dismissTimer: number | undefined
    let dismissing = false
    let wasShort = false
    let baselineWidth = window.innerWidth
    let baselineHeight = window.innerHeight

    function clearDismissing() {
      dismissing = false
      clearTimeout(dismissTimer)
      dismissTimer = undefined
    }

    function syncViewport() {
      const width = window.innerWidth
      if (width !== baselineWidth) {
        baselineWidth = width
        baselineHeight = window.innerHeight
      } else if (window.innerHeight > baselineHeight) {
        baselineHeight = window.innerHeight
      }
      const v = window.visualViewport
      if (v && Math.abs(v.scale - 1) < 0.02 && v.height > baselineHeight) {
        baselineHeight = v.height
      }
      const referenceHeight = matchMedia('(pointer:coarse)').matches
        ? Math.max(window.innerHeight, baselineHeight)
        : window.innerHeight
      const state = readAskViewport(v, referenceHeight)
      if (dismissing) {
        if (state && (state.keyboard || state.top > 1)) return
        clearDismissing()
      }
      let short = false
      let keyboard = false
      if (state) {
        host.style.setProperty('--ask-height', state.height + 'px')
        host.style.setProperty('--ask-top', state.top + 'px')
        short = state.short
        keyboard = state.keyboard
      } else if (!v) {
        host.style.removeProperty('--ask-height')
        host.style.removeProperty('--ask-top')
        short = window.innerHeight < 540
      } else {
        short = frame.hasAttribute('data-short')
        keyboard = frame.hasAttribute('data-keyboard')
      }
      frame.toggleAttribute('data-short', short)
      frame.toggleAttribute('data-keyboard', keyboard)
      if (short && !wasShort && !hasTurns.current) list.scrollTop = 0
      wasShort = short
      sizeEditor()
      measure()
    }

    function scheduleSync() {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(syncViewport)
    }

    function onFocusIn() {
      clearDismissing()
      scheduleSync()
    }

    function onFocusOut(event: FocusEvent) {
      const next = event.relatedTarget
      if (
        next instanceof HTMLElement &&
        frame.contains(next) &&
        next.matches('textarea, input')
      ) {
        return
      }
      const top =
        Number.parseFloat(host.style.getPropertyValue('--ask-top')) || 0
      if (!frame.hasAttribute('data-keyboard') && top <= 0) return
      // iOS Safari can animate the visual viewport back to y=0 several hundred ms
      // before visualViewport reports offsetTop: 0. Reset immediately so the chat
      // never hangs halfway down the screen after tapping Done.
      dismissing = true
      clearTimeout(dismissTimer)
      dismissTimer = window.setTimeout(() => {
        clearDismissing()
        syncViewport()
      }, 450)
      host.style.setProperty('--ask-top', '0px')
      host.style.removeProperty('--ask-height')
      const short = window.innerHeight < 540
      frame.toggleAttribute('data-short', short)
      frame.removeAttribute('data-keyboard')
      wasShort = short
      sizeEditor()
      measure()
    }

    syncViewport()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    const v = window.visualViewport
    v?.addEventListener('resize', scheduleSync)
    v?.addEventListener('scroll', scheduleSync)
    window.addEventListener('resize', scheduleSync)
    frame.addEventListener('focusin', onFocusIn)
    frame.addEventListener('focusout', onFocusOut)
    return () => {
      cancelAnimationFrame(raf)
      clearDismissing()
      observer.disconnect()
      v?.removeEventListener('resize', scheduleSync)
      v?.removeEventListener('scroll', scheduleSync)
      window.removeEventListener('resize', scheduleSync)
      frame.removeEventListener('focusin', onFocusIn)
      frame.removeEventListener('focusout', onFocusOut)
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

  function follow(recordFocus: AskFocus) {
    update((thread) => ({ ...thread, focus: recordFocus }))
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
              input.current?.focus({ preventScroll: true })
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
              {scope.matterSlug || scope.receiptSlug || scope.trackerSlug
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
                follow={scope.matterSlug || scope.receiptSlug ? undefined : follow}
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
                focus ? 'Remove follow-up record' : 'Ask all of Louisiana'
              }
              title={focus?.headline ?? title}
            >
              <Icon
                name={
                  scope.place &&
                  !focus &&
                  !scope.matterSlug &&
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
                focus || scope.matterSlug || scope.receiptSlug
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
