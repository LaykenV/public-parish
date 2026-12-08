import { useNavigate } from '@tanstack/react-router'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

import type { JurisdictionSlug } from '../../../convex/validators'
import { summarize } from './overview'
import type { Overview } from './overview'
import { PARISHES, pickerRows, placeName, splitMatch } from './parishes'

// Below this width the picker is a sheet from the bottom of the screen.
const SHEET = '(max-width: 639.98px)'
const FINE_POINTER = '(hover: hover) and (pointer: fine)'
const STILL = '(prefers-reduced-motion: reduce)'
const POPOVER_HEIGHT = 476

const rowKey = (place: JurisdictionSlug | undefined) => place ?? 'all'

const STEPS = new Map<string, 1 | -1 | 'first' | 'last'>([
  ['ArrowDown', 1],
  ['ArrowUp', -1],
  ['Home', 'first'],
  ['End', 'last'],
])

// "25", or "500+" when the overview stopped counting.
export function receiptCount(
  overview: Overview | undefined,
  place: JurisdictionSlug | undefined,
) {
  if (!overview) return undefined
  const receipts = summarize(overview, place).receipts
  return { receipts, text: `${receipts}${overview.capped ? '+' : ''}` }
}

// The place chooser on the home card. It lists the places with receipts,
// then every other Louisiana parish as coming soon. A coming-soon parish
// opens the alerts page with that parish picked, so a reader can follow it
// before it has a source. A popover on a desktop, a sheet on a phone, where
// it is the only place control on the card.
export function ParishPicker({
  place,
  tracked,
  overview,
  onPlace,
}: {
  place: JurisdictionSlug | undefined
  // Parishes with receipts, in the order to list them.
  tracked: Array<JurisdictionSlug>
  overview: Overview | undefined
  onPlace: (place: JurisdictionSlug | undefined) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // The row the arrow keys are on.
  const [active, setActive] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // Set by the arrow keys, so only they scroll the list.
  const follow = useRef(false)
  const id = useId()
  const optionId = (key: string) => `${id}-opt-${key}`
  const navigate = useNavigate()

  const rows = pickerRows(query, tracked)
  // Every row the arrow keys can land on, top to bottom.
  const keys: Array<string> = [
    ...rows.tracked.map((row) => rowKey(row.place)),
    ...rows.soon.map((row) => row.place),
  ]
  const activeKey = active !== null && keys.includes(active) ? active : null
  const current = receiptCount(overview, place)

  const close = (refocus = false) => {
    setOpen(false)
    if (refocus) trigger.current?.focus({ preventScroll: true })
  }

  // Desktop only. Give the popover the room below the button, and scroll
  // the page a little when there is not enough.
  const fit = () => {
    const node = pop.current
    const button = trigger.current
    if (!node || !button) return
    if (window.matchMedia(SHEET).matches) {
      node.style.removeProperty('--pop-max')
      return
    }
    const rect = button.getBoundingClientRect()
    const room = window.innerHeight - rect.bottom - 24
    let height = Math.min(POPOVER_HEIGHT, room)
    if (room < POPOVER_HEIGHT) {
      const shift = Math.min(POPOVER_HEIGHT - room, Math.max(0, rect.top - 16))
      if (shift > 0) {
        window.scrollBy({
          top: shift,
          behavior: window.matchMedia(STILL).matches ? 'instant' : 'smooth',
        })
      }
      height = room + shift
    }
    node.style.setProperty('--pop-max', `${Math.max(240, height)}px`)
  }

  useLayoutEffect(() => {
    if (!open) return
    fit()
    // A phone keyboard would cover the list, so only a mouse user gets the
    // caret.
    const focusOn = window.matchMedia(FINE_POINTER).matches
      ? input.current
      : pop.current
    focusOn?.focus({ preventScroll: true })
  }, [open])

  useEffect(() => {
    if (!open) return
    // A press outside closes it. The scrim closes on click instead, so a
    // tap on it never lands on the page underneath.
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && root.current?.contains(event.target))
        return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', fit)
    // The sheet holds the page still behind it. See home-hero.css.
    document.documentElement.classList.add('picker-open')
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', fit)
      document.documentElement.classList.remove('picker-open')
    }
  }, [open])

  useEffect(() => {
    if (!follow.current || activeKey === null) return
    follow.current = false
    document
      .getElementById(`${id}-opt-${activeKey}`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeKey, id])

  const choose = (next: JurisdictionSlug | undefined) => {
    close(true)
    if (next !== place) onPlace(next)
  }

  // A parish with no receipts has no feed to show. Its row goes to the
  // alerts page instead.
  const followSoon = (next: JurisdictionSlug) => {
    close()
    void navigate({ to: '/following', search: { place: next } })
  }

  const move = (step: 1 | -1 | 'first' | 'last') => {
    if (keys.length === 0) return
    const at = activeKey === null ? -1 : keys.indexOf(activeKey)
    let next = step === 'first' ? 0 : keys.length - 1
    if (step === 1) next = (at + 1) % keys.length
    if (step === -1) next = at <= 0 ? keys.length - 1 : at - 1
    follow.current = true
    setActive(keys[next])
  }

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Tab') return close()
    const step = STEPS.get(event.key)
    if (step !== undefined) {
      event.preventDefault()
      return move(step)
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows.tracked.find(
        (entry) => rowKey(entry.place) === activeKey,
      )
      if (row) return choose(row.place)
      const soon = rows.soon.find((entry) => entry.place === activeKey)
      if (soon) followSoon(soon.place)
    }
  }

  return (
    <div className="picker" ref={root}>
      <button
        aria-controls={open ? `${id}-pop` : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="picker-trigger"
        onClick={() => {
          if (open) return close()
          setQuery('')
          setActive(rowKey(place))
          setOpen(true)
        }}
        ref={trigger}
        type="button"
      >
        {/* A phone shows one button and no shortcuts, so with nothing
            picked the button says what it is for. */}
        <span className="picker-name">
          {place ? (
            placeName(place)
          ) : (
            <>
              <span className="picker-wide">All Louisiana</span>
              <span className="picker-narrow">Choose your parish</span>
            </>
          )}
        </span>
        {current ? (
          <span className={`picker-count ${place ? '' : 'picker-wide'}`}>
            · {current.text}
            <span className="picker-narrow">
              {current.receipts === 1 ? ' receipt' : ' receipts'}
            </span>
          </span>
        ) : null}
        <Chevron />
      </button>
      {open ? (
        <>
          <div className="picker-scrim" onClick={() => close()} />
          <div
            aria-label="Choose your parish"
            className="picker-pop"
            id={`${id}-pop`}
            ref={pop}
            role="dialog"
            tabIndex={-1}
          >
            <div className="picker-head">
              <p className="picker-title">Choose your parish</p>
              <button
                aria-label="Close"
                className="picker-close"
                onClick={() => close(true)}
                type="button"
              >
                <svg aria-hidden="true" viewBox="0 0 20 20">
                  <path
                    d="m5.5 5.5 9 9m0-9-9 9"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeWidth="1.75"
                  />
                </svg>
              </button>
            </div>
            <div className="picker-search">
              <SearchIcon className="picker-search-icon" />
              <input
                aria-activedescendant={
                  activeKey === null ? undefined : optionId(activeKey)
                }
                aria-autocomplete="list"
                aria-controls={`${id}-list`}
                aria-expanded="true"
                aria-label="Search all 64 Louisiana parishes"
                autoCapitalize="off"
                autoComplete="off"
                autoCorrect="off"
                className="picker-input"
                enterKeyHint="search"
                onChange={(event) => {
                  const typed = event.target.value
                  const found = pickerRows(typed, tracked)
                  const first = found.tracked.at(0) ?? found.soon.at(0)
                  setQuery(typed)
                  setActive(typed.trim() && first ? rowKey(first.place) : null)
                  if (list.current) list.current.scrollTop = 0
                }}
                onKeyDown={onInputKeyDown}
                placeholder="Search all 64 Louisiana parishes…"
                ref={input}
                role="combobox"
                spellCheck={false}
                type="text"
                value={query}
              />
            </div>
            <div
              aria-label="Places"
              className="picker-list"
              id={`${id}-list`}
              ref={list}
              role="listbox"
            >
              {rows.tracked.length === 0 && rows.soon.length === 0 ? (
                <p className="picker-empty">
                  No Louisiana parish matches &ldquo;{query.trim()}&rdquo;.
                </p>
              ) : null}
              {rows.tracked.length > 0 ? (
                <div
                  aria-labelledby={`${id}-tracked`}
                  className="picker-group"
                  role="group"
                >
                  <p className="picker-group-label" id={`${id}-tracked`}>
                    Tracking now
                  </p>
                  {rows.tracked.map((row) => {
                    const key = rowKey(row.place)
                    const count = receiptCount(overview, row.place)
                    return (
                      <button
                        aria-selected={row.place === place}
                        className={`opt ${key === activeKey ? 'is-active' : ''}`}
                        id={optionId(key)}
                        key={key}
                        onClick={() => choose(row.place)}
                        role="option"
                        tabIndex={-1}
                        type="button"
                      >
                        <span aria-hidden="true" className="opt-dot" />
                        <span className="opt-name">
                          <Marked name={row.name} query={query} />
                        </span>
                        {count ? (
                          <span className="opt-count">
                            {count.text}{' '}
                            {count.receipts === 1 ? 'receipt' : 'receipts'}
                          </span>
                        ) : null}
                        <svg
                          aria-hidden="true"
                          className="opt-check"
                          viewBox="0 0 16 16"
                        >
                          <path
                            d="m3.5 8.5 3 3 6-7"
                            fill="none"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="1.9"
                          />
                        </svg>
                      </button>
                    )
                  })}
                </div>
              ) : null}
              {rows.soon.length > 0 ? (
                <div
                  aria-labelledby={`${id}-soon`}
                  className="picker-group"
                  role="group"
                >
                  <p className="picker-group-label" id={`${id}-soon`}>
                    <span>Coming soon</span>
                    <span className="picker-group-count">
                      {rows.soon.length}
                    </span>
                  </p>
                  {rows.soon.map((row) => (
                    <button
                      aria-selected="false"
                      className={`opt is-soon ${row.place === activeKey ? 'is-active' : ''}`}
                      id={optionId(row.place)}
                      key={row.place}
                      onClick={() => followSoon(row.place)}
                      role="option"
                      tabIndex={-1}
                      type="button"
                    >
                      <span aria-hidden="true" className="opt-dot" />
                      <span className="opt-name">
                        <Marked name={row.name} query={query} />
                      </span>
                      <span className="opt-count">Get alerts</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <p className="picker-foot">
              Tracking {tracked.length} of {PARISHES.length} parishes, plus
              statewide records.
            </p>
          </div>
        </>
      ) : null}
    </div>
  )
}

function Marked({ name, query }: { name: string; query: string }) {
  const [before, match, after] = splitMatch(name, query)
  if (!match) return name
  return (
    <>
      {before}
      <mark>{match}</mark>
      {after}
    </>
  )
}

export function Chevron() {
  return (
    <svg aria-hidden="true" className="picker-chev" viewBox="0 0 16 16">
      <path
        d="m4 6 4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.75"
      />
    </svg>
  )
}

export function SearchIcon({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 20 20">
      <circle
        cx="9"
        cy="9"
        fill="none"
        r="5.75"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path
        d="M13.4 13.4 17 17"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.75"
      />
    </svg>
  )
}
