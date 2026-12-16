import { useLayoutEffect, useRef } from 'react'
import { Icon } from './icon'

export function Sheet({
  title,
  close,
  children,
}: {
  title: string
  close: () => void
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    if (matchMedia('(pointer:fine)').matches)
      node.querySelector('input')?.focus()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className="paper-sheet"
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="sheet-interior">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-2xl font-bold tracking-tight">{title}</h2>
          <button
            className="paper-icon -mr-2"
            aria-label="Close"
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
