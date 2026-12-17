import { useMemo, useSyncExternalStore } from 'react'
import { Icon } from './icon'

const key = 'pp-saved'
const changed = 'pp-bookmarks'
function read() {
  try {
    return localStorage.getItem(key) ?? '[]'
  } catch {
    return '[]'
  }
}
function subscribe(fn: () => void) {
  window.addEventListener(changed, fn)
  window.addEventListener('storage', fn)
  return () => {
    window.removeEventListener(changed, fn)
    window.removeEventListener('storage', fn)
  }
}
export function useBookmarks(): Array<string> {
  const raw = useSyncExternalStore(subscribe, read, () => '[]')
  return useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed)
        ? parsed.filter(
            (s): s is string => typeof s === 'string' && /^[a-z0-9-]+$/.test(s),
          )
        : []
    } catch {
      return []
    }
  }, [raw])
}

export function Bookmark({
  slug,
  describedBy,
}: {
  slug: string
  describedBy?: string
}) {
  const saved = useBookmarks()
  const on = saved.includes(slug)
  function toggle() {
    try {
      localStorage.setItem(
        key,
        JSON.stringify(on ? saved.filter((s) => s !== slug) : [slug, ...saved]),
      )
      window.dispatchEvent(new Event(changed))
    } catch {
      window.alert('Allow storage on this device to save receipts.')
    }
  }
  return (
    <button
      className="paper-icon bookmark"
      aria-label={on ? 'Remove saved receipt' : 'Save receipt'}
      aria-pressed={on}
      aria-describedby={describedBy}
      onClick={toggle}
    >
      <Icon name="saved" />
    </button>
  )
}
