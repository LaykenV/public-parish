import { useCallback, useSyncExternalStore } from 'react'
import { chicagoDay } from './chicago-day'

// One timer for the whole page, including the feed, Saved and open drawers.
// A Chicago day can have 23 or 25 hours. Find the boundary in the same
// calendar that supplies the snapshot instead of assuming a fixed offset.
function nextMidnight(now: number) {
  const today = chicagoDay(now)
  let lo = now
  let hi = now + 26 * 3_600_000
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2)
    if (chicagoDay(mid) === today) lo = mid
    else hi = mid
  }
  return hi
}

const listeners = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined

function schedule() {
  clearTimeout(timer)
  const now = Date.now()
  timer = setTimeout(refresh, nextMidnight(now) - now)
}

function refresh() {
  schedule()
  for (const notify of listeners) notify()
}

export function subscribeChicagoDay(notify: () => void) {
  listeners.add(notify)
  if (listeners.size === 1) {
    schedule()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('pageshow', refresh)
    window.addEventListener('focus', refresh)
  }
  return () => {
    listeners.delete(notify)
    if (listeners.size) return
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', refresh)
    window.removeEventListener('pageshow', refresh)
    window.removeEventListener('focus', refresh)
  }
}

export function useChicagoDay() {
  return useSyncExternalStore(subscribeChicagoDay, chicagoDay, chicagoDay)
}

// Receipt follow-ups have an exact clock. A date-only deadline uses the
// separate calendar subscription above and remains valid all day.
export function subscribeDueTime(at: number | undefined, notify: () => void) {
  if (at === undefined || Date.now() >= at) return () => {}
  let wake: ReturnType<typeof setTimeout>
  const check = () => {
    clearTimeout(wake)
    const delay = at - Date.now()
    if (delay <= 0) notify()
    else wake = setTimeout(check, Math.min(delay, 2_147_483_647))
  }
  check()
  document.addEventListener('visibilitychange', check)
  window.addEventListener('pageshow', check)
  window.addEventListener('focus', check)
  return () => {
    clearTimeout(wake)
    document.removeEventListener('visibilitychange', check)
    window.removeEventListener('pageshow', check)
    window.removeEventListener('focus', check)
  }
}
export function useDueTime(at?: number) {
  const subscribe = useCallback(
    (notify: () => void) => subscribeDueTime(at, notify),
    [at],
  )
  const reached = () => at !== undefined && Date.now() >= at
  return useSyncExternalStore(subscribe, reached, reached)
}
