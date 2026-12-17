import { useLayoutEffect, useRef } from 'react'
import { Icon } from './icon'

export function Sheet({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: React.ReactNode | ((dismiss: () => void) => React.ReactNode)
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const dragStart = useRef<number | null>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    // Start at the title on touch so opening a picker never summons the keyboard.
    const search = matchMedia('(pointer:fine)').matches
      ? node.querySelector<HTMLInputElement>('input[type="search"]')
      : null
    const target = search ?? node.querySelector('h2')
    target?.setAttribute('autofocus', '')
    node.showModal()
    target?.focus({ preventScroll: true })

    // Safari resizes the visual viewport, not the layout, for the keyboard.
    const viewport = window.visualViewport
    function fit() {
      if (!viewport || viewport.scale !== 1) return
      node.toggleAttribute('data-short', viewport.height < 400)
      node.style.setProperty('--visible-top', viewport.offsetTop + 'px')
      node.style.setProperty('--visible-height', viewport.height + 'px')
      node.style.setProperty(
        '--visible-bottom',
        viewport.height + viewport.offsetTop + 'px',
      )
    }
    fit()
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    return () => {
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
      node.close()
    }
  }, [])

  function dismiss() {
    const node = ref.current
    if (!node?.open || node.classList.contains('closing')) return
    node.classList.add('closing')
    const motion = node
      .getAnimations()
      .find(
        (a) =>
          a instanceof CSSTransition && a.transitionProperty === 'transform',
      )
    if (!motion) close()
    else
      void motion.finished
        .catch(() => {})
        .then(() => {
          if (node.open) close()
        })
  }

  function release(event: React.PointerEvent<HTMLDivElement>) {
    const node = ref.current
    if (
      !node ||
      !event.currentTarget.hasPointerCapture(event.pointerId) ||
      dragStart.current === null
    )
      return
    const distance = event.clientY - dragStart.current
    dragStart.current = null
    node.removeAttribute('data-dragging')
    node.style.removeProperty('transform')
    if (
      event.type === 'pointerup' &&
      distance > Math.min(96, node.offsetHeight / 4)
    )
      dismiss()
  }

  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="paper-sheet"
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss()
      }}
    >
      <div className="sheet-interior">
        <div
          className="sheet-title"
          onPointerDown={(event) => {
            if (
              !event.isPrimary ||
              event.button !== 0 ||
              (event.target as HTMLElement).closest('button') ||
              !matchMedia('(max-width:600px)').matches
            )
              return
            dragStart.current = event.clientY
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const node = ref.current
            if (
              !node ||
              dragStart.current === null ||
              !event.currentTarget.hasPointerCapture(event.pointerId)
            )
              return
            const distance = Math.max(0, event.clientY - dragStart.current)
            node.setAttribute('data-dragging', '')
            node.style.transform = 'translateY(' + distance + 'px)'
          }}
          onPointerUp={release}
          onPointerCancel={release}
        >
          <h2
            tabIndex={-1}
            className="text-2xl font-bold tracking-tight outline-none"
          >
            {title}
          </h2>
          <button
            className="paper-icon -mr-2"
            aria-label="Close"
            type="button"
            onClick={dismiss}
          >
            <Icon name="close" />
          </button>
        </div>
        {typeof children === 'function' ? children(dismiss) : children}
      </div>
    </dialog>
  )
}
