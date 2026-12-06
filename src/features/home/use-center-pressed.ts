import { useEffect } from 'react'
import type { RefObject } from 'react'

// On a phone a filter row scrolls sideways. The pressed filter may be off
// screen, so bring it into view without moving the page.
export function useCenterPressed(
  row: RefObject<HTMLElement | null>,
  pressedKey: string | undefined,
) {
  useEffect(() => {
    const node = row.current
    const pressed = node?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!node || !pressed) return
    const left = pressed.offsetLeft - node.offsetLeft
    const target = left - (node.clientWidth - pressed.offsetWidth) / 2
    node.scrollTo({ left: Math.max(0, target) })
  }, [row, pressedKey])
}
