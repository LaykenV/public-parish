import { useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import type { JurisdictionSlug } from '../../../convex/validators'
import { rememberPlace } from '../../lib/remembered-place'
import { Icon } from '../../components/icon'
import { Sheet } from '../../components/sheet'
import { matchingPlaces, placeName } from './parishes'

export function useChoosePlace() {
  const navigate = useNavigate()
  return (place?: JurisdictionSlug) => {
    rememberPlace(place)
    void navigate({ to: '/', search: { place }, resetScroll: true })
  }
}

export function ParishPicker({
  place,
  close,
}: {
  place?: JurisdictionSlug
  close: () => void
}) {
  const choose = useChoosePlace()
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const selection = useRef<{ place?: JurisdictionSlug } | null>(null)
  const matches = matchingPlaces(query)
  function finish() {
    close()
    if (selection.current) choose(selection.current.place)
  }
  return (
    <Sheet title="Find your parish" close={finish}>
      {(dismiss) => (
        <>
          <label className="mt-2 mb-3 flex items-center gap-3 rounded-xl border border-line bg-canvas px-3 py-3 focus-within:ring-2 focus-within:ring-violet">
            <Icon name="ask" />
            <input
              aria-label="Parish name"
              type="search"
              autoComplete="off"
              className="w-full min-w-0 text-[17px] outline-none"
              placeholder="Parish name"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                if (list.current) list.current.scrollTop = 0
              }}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.nativeEvent.isComposing &&
                  matches.length
                ) {
                  selection.current = { place: matches[0] }
                  dismiss()
                }
              }}
            />
          </label>
          <div ref={list} className="sheet-list sheet-results">
            {matches.map((p) => (
              <button
                key={p ?? 'all'}
                onClick={() => {
                  selection.current = { place: p }
                  dismiss()
                }}
                aria-pressed={p === place}
              >
                {placeName(p)}
                {p === place && <Icon name="check" />}
              </button>
            ))}
            {!matches.length && <p>No parish found. Try fewer letters.</p>}
          </div>
        </>
      )}
    </Sheet>
  )
}
export function ChooseButton({
  children,
  place,
  className,
}: {
  children: React.ReactNode
  place?: JurisdictionSlug
  className?: string
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        className={className}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        {children}
        <Icon name="down" />
      </button>
      {open && <ParishPicker place={place} close={() => setOpen(false)} />}
    </>
  )
}
