import { useLocation } from '@tanstack/react-router'
import { useLayoutEffect, useRef } from 'react'
import { AskChat } from './ask-page'
import type { AskOptions } from './ask-provider'

export default function AskDrawer({
  options,
  open,
  close,
}: {
  options: AskOptions
  open: boolean
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const href = useLocation({ select: (location) => location.href })
  const previous = useRef(href)
  useLayoutEffect(() => {
    if (previous.current !== href) close()
    previous.current = href
  }, [href, close])
  useLayoutEffect(() => {
    const element = dialog.current
    if (!open || !element) return
    const target = matchMedia('(pointer:fine)').matches
      ? 'textarea'
      : '.ask-head strong'
    const initial = element.querySelector<HTMLElement>(target)
    initial?.setAttribute('autofocus', '')
    element.showModal()
    initial?.focus({ preventScroll: true })
    initial?.removeAttribute('autofocus')
    return () => element.close()
  }, [open])
  return (
    <dialog
      ref={dialog}
      aria-label="Ask Public Parish"
      className="ask-drawer"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <AskChat open={open} options={options} close={close} />
    </dialog>
  )
}
