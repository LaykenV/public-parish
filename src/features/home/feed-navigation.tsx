import { useLocation } from '@tanstack/react-router'
import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { JurisdictionSlug } from '../../../convex/validators'
import { parsePlace } from '../../lib/labels'
import { rememberedPlace } from '../../lib/remembered-place'

const Place = createContext<JurisdictionSlug | undefined>(undefined)

// A shared parish link should follow the reader into receipts and alerts.
// Only an explicit pick changes the browser's preference for future visits.
export function FeedNavigation({ children }: { children: React.ReactNode }) {
  const location = useLocation()
  const [last, setLast] = useState(rememberedPlace)
  const onFeed = location.pathname === '/' && !location.search.saved
  // Browsing another parish’s sources should leave Ask and Alerts alone.
  const linked =
    location.pathname === '/about'
      ? undefined
      : parsePlace(location.search.place)
  const place = onFeed ? linked : (linked ?? last)
  useLayoutEffect(() => setLast(place), [place])
  return <Place.Provider value={place}>{children}</Place.Provider>
}

export function useFeedPlace() {
  return useContext(Place)
}

// The router restores scroll before a live query has rebuilt the list.
// Keep only the last opened row's position, never a copy of the receipts.
let position: { key: string; count: number; top: number } | undefined
export function useFeedReturn(
  count: number,
  loadMore?: () => void,
  loading = false,
) {
  const key = useLocation({ select: (l) => l.state.__TSR_key ?? l.href })
  const [target, setTarget] = useState(() =>
    position?.key === key ? position : undefined,
  )
  useLayoutEffect(() => {
    if (position === target) position = undefined
    if (!target || loading) return
    if (count < target.count && loadMore) {
      loadMore()
      return
    }
    const frame = requestAnimationFrame(() => {
      window.scrollTo(0, target.top)
      setTarget(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [count, loadMore, loading, target])
  return (event: React.MouseEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest('a[href^="/receipt/"]')
    ) {
      position = { key, count, top: window.scrollY }
    }
  }
}
