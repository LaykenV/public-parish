import { noticeHeadline, receiptDisplay } from '../../lib/receipt-display'
import { chicagoDay } from '../../lib/chicago-day'
import { useEffect, useRef, useState } from 'react'

import type { PublicReceipt } from '../../lib/types'
import { ReportDialog } from './report-dialog'

// The canvas code loads on first click, not with the page.
async function renderCard(receipt: PublicReceipt): Promise<Blob> {
  const card = await import('../share-card/draw-share-card')
  const canvas = document.createElement('canvas')
  await card.drawShareCard(canvas, card.cardFromReceipt(receipt), '4:5')
  return await card.canvasToPng(canvas)
}

export function ShareActions({ receipt }: { receipt: PublicReceipt }) {
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [canCopy, setCanCopy] = useState(false)
  const [reporting, setReporting] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    setCanCopy(typeof ClipboardItem !== 'undefined' && 'clipboard' in navigator)
    return () => clearTimeout(timer.current)
  }, [])

  const flash = (text: string) => {
    setNote(text)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setNote(null), 2_000)
  }

  const share = async () => {
    setBusy(true)
    try {
      const blob = await renderCard(receipt)
      const filename = `public-parish-${receipt.slug}.png`
      const file = new File([blob], filename, { type: 'image/png' })
      if ('canShare' in navigator && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({
            files: [file],
            title: noticeHeadline(
              receipt.headline,
              receiptDisplay(receipt, chicagoDay()),
            ),
          })
          flash('Shared')
          return
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError') {
            return
          }
          // The share sheet refused. Save the file instead.
        }
      }
      const { downloadBlob } = await import('../share-card/draw-share-card')
      downloadBlob(blob, filename)
      flash('Saved')
    } catch {
      flash('The card did not render')
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': renderCard(receipt) }),
      ])
      flash('Copied')
    } catch {
      flash('Copy did not work')
    }
  }

  return (
    <div className="mt-14 border-t border-line pt-8">
      {!receipt.archive && !receipt.decision?.archived && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => void share()}
            type="button"
          >
            Share card
          </button>
          {canCopy ? (
            <button
              className="btn btn-secondary"
              onClick={() => void copy()}
              type="button"
            >
              Copy image
            </button>
          ) : null}
          <span
            aria-live="polite"
            className="text-[15px] font-[550] text-ink-soft empty:sr-only"
            role="status"
          >
            {note}
          </span>
        </div>
      )}
      <button
        id="correction"
        className="link-quiet mt-3"
        onClick={() => setReporting(true)}
        type="button"
      >
        Report an error
      </button>
      {reporting ? (
        <ReportDialog
          onClose={() => setReporting(false)}
          receiptSlug={receipt.slug}
        />
      ) : null}
    </div>
  )
}
