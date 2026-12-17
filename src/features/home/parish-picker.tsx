import { useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery } from 'convex/react'
import { api } from '../../../convex/_generated/api'
import type { JurisdictionSlug } from '../../../convex/validators'
import { rememberPlace } from '../../lib/remembered-place'
import { Icon } from '../../components/icon'
import { Sheet } from '../../components/sheet'
import { coverageCounts } from './overview'
import { groupPlacesByCoverage, matchingPlaces, placeName } from './parishes'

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
  const overview = useQuery(api.receipts.public.overview)
  const coverage = useMemo(() => coverageCounts(overview), [overview])
  const grouped = useMemo(
    () =>
      overview && coverage.coveredParishes > 0
        ? groupPlacesByCoverage(coverage.coveredPlaces)
        : undefined,
    [overview, coverage],
  )
  const coveredHeadingId = useId()
  const uncoveredHeadingId = useId()
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const selection = useRef<{ place?: JurisdictionSlug } | null>(null)
  const matches = matchingPlaces(query)
  const searching = query.trim().length > 0
  function finish() {
    close()
    if (selection.current) choose(selection.current.place)
  }
  function renderRow(
    p: JurisdictionSlug | undefined,
    dismiss: () => void,
    muted = false,
  ) {
    const count = overview
      ? p === undefined
        ? coverage.total
        : coverage.byPlace.get(p)
      : undefined
    const isCovered =
      overview !== undefined &&
      (p === undefined ? coverage.total > 0 : coverage.coveredPlaces.has(p))
    return (
      <button
        key={p ?? 'all'}
        className={muted ? 'sheet-muted' : undefined}
        onClick={() => {
          selection.current = { place: p }
          dismiss()
        }}
        aria-pressed={p === place}
      >
        <span>{placeName(p)}</span>
        <span className="sheet-row-end">
          {overview && (
            <span className={isCovered ? 'sheet-count' : 'sheet-count-none'}>
              {count !== undefined && count > 0 ? (
                <>
                  {count}
                  {overview.capped ? '+' : ''}
                  <span className="sr-only">
                    {' '}
                    {count === 1 ? 'record' : 'records'}
                  </span>
                </>
              ) : isCovered ? (
                <>
                  Live<span className="sr-only">, records available</span>
                </>
              ) : (
                <>
                  Alerts<span className="sr-only"> only, no records yet</span>
                </>
              )}
            </span>
          )}
          {p === place && <Icon name="check" />}
        </span>
      </button>
    )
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
            {!searching && grouped ? (
              <>
                {grouped.top.map((p) => renderRow(p, dismiss))}
                <div
                  className="sheet-section"
                  role="group"
                  aria-labelledby={coveredHeadingId}
                >
                  <p id={coveredHeadingId} className="sheet-group">
                    With receipts · {grouped.covered.length}{' '}
                    {grouped.covered.length === 1 ? 'parish' : 'parishes'}
                  </p>
                  {grouped.covered.map((p) => renderRow(p, dismiss))}
                </div>
                {grouped.uncovered.length > 0 && (
                  <div
                    className="sheet-section"
                    role="group"
                    aria-labelledby={uncoveredHeadingId}
                  >
                    <p id={uncoveredHeadingId} className="sheet-group">
                      Not covered yet · Get email alerts
                    </p>
                    {grouped.uncovered.map((p) => renderRow(p, dismiss, true))}
                  </div>
                )}
              </>
            ) : (
              <>
                {matches.map((p) =>
                  renderRow(
                    p,
                    dismiss,
                    overview !== undefined &&
                      p !== undefined &&
                      !coverage.coveredPlaces.has(p),
                  ),
                )}
                {!matches.length && <p>No parish found. Try fewer letters.</p>}
              </>
            )}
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
