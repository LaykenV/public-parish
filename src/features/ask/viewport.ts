export type AskViewportState = {
  height: number
  top: number
  short: boolean
  keyboard: boolean
}

const SHORT_HEIGHT = 540
const KEYBOARD_DELTA = 120

// Safari shrinks visualViewport and pans offsetTop for the software keyboard
// without resizing the layout viewport, while Android resizes innerHeight too.
// Pass a reference height (e.g. max height seen at the current width on touch
// devices) so tall Android phones also detect the keyboard drop.
export function readAskViewport(
  viewport:
    Pick<VisualViewport, 'height' | 'offsetTop' | 'scale'> | null | undefined,
  referenceHeight: number,
): AskViewportState | null {
  if (!viewport) return null
  if (viewport.height <= 0 || Math.abs(viewport.scale - 1) >= 0.02) return null
  const height = Math.round(viewport.height)
  const top = Math.max(0, Math.round(viewport.offsetTop))
  const keyboard = referenceHeight - height > KEYBOARD_DELTA
  const short = height < SHORT_HEIGHT || keyboard
  return { height, top, short, keyboard }
}
