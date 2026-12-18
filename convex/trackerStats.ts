import type { DatedReceipt } from '../src/lib/receipt-display'
import { receiptDisplay } from '../src/lib/receipt-display'

// A tracker groups separate matters. Only the linked receipt can establish a
// result. A late import of an old notice must not replace a newer change.
export function trackerDisplay<T extends DatedReceipt>(
  receipts: readonly T[],
  today: string,
) {
  const rows = receipts.map((receipt) => ({
    receipt,
    display: receiptDisplay(receipt, today),
  }))
  const latest = rows.find(({ display }) => !display.historical) ?? rows.at(0)
  const next = rows
    .flatMap(({ receipt, display }) => {
      const { deadline } = display
      return deadline?.kind === 'upcoming' ? [{ receipt, deadline }] : []
    })
    .sort((a, b) => a.deadline.date.localeCompare(b.deadline.date))
    .at(0)
  const statusLabel = latest
    ? latest.display.historical
      ? latest.display.status
      : `Latest receipt: ${latest.display.status}`
    : 'No receipts yet'
  return { latest, statusLabel, next }
}
